"""建模保留期清理的单活租约、小批提交、语句超时与事务外对象清理契约。"""

import asyncio
import contextlib
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStore, ObjectStoreError
from platform_server import container as container_module
from platform_server import worker
from platform_server.apps.modeling.crud import node_run_crud, run_crud
from platform_server.apps.modeling.models import ModelingRun
from platform_server.apps.modeling.services import retention
from platform_server.apps.modeling.services.artifact_store import run_prefix
from platform_server.apps.modeling.services.retention import (
    ModelingRetention,
    RetentionOptions,
    reap_stale,
    sweep_expired,
)
from platform_server.apps.modeling.services.sessions import Sessions
from platform_server.lease import Lease
from unit.publish_fakes import FakeLease
from unit.wiring_fakes import build_container, build_settings


@dataclass
class _Dialect:
    name: str


@dataclass
class _Bind:
    dialect: _Dialect


@dataclass
class _ScalarResult:
    items: list[object] = field(default_factory=list[object])
    rowcount: int = 0

    def scalars(self) -> "_ScalarResult":
        return self

    def all(self) -> list[object]:
        return list(self.items)


@dataclass
class RecordingSession:
    """记下执行的语句文本，按方言模拟 PostgreSQL 或 SQLite。"""

    dialect_name: str
    statements: list[str]
    events: list[str]
    result: _ScalarResult = field(default_factory=_ScalarResult)

    def get_bind(self) -> _Bind:
        return _Bind(dialect=_Dialect(name=self.dialect_name))

    async def execute(self, statement: object, *_args: object) -> _ScalarResult:
        self.statements.append(str(statement))
        self.events.append(f"sql:{statement}")
        return self.result


@dataclass
class RecordingSessions:
    """记下每次事务边界、语句与当前是否有事务在途。"""

    dialect_name: str = "postgresql"
    opened: int = 0
    is_in_transaction: bool = False
    statements: list[str] = field(default_factory=list[str])
    events: list[str] = field(default_factory=list[str])

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        self.opened += 1
        self.is_in_transaction = True
        self.events.append(f"tx_open:{self.opened}")
        try:
            yield cast(
                AsyncSession,
                RecordingSession(
                    self.dialect_name, self.statements, self.events
                ),
            )
        finally:
            self.is_in_transaction = False
            self.events.append(f"tx_close:{self.opened}")


@dataclass
class TrackingStore:
    """记下 S3 删除前缀并断言绝不在数据库事务内执行。"""

    sessions: RecordingSessions
    deleted: list[str] = field(default_factory=list[str])
    has_open_transaction: bool = False
    fail_on: set[str] = field(default_factory=set[str])
    timeout_on: set[str] = field(default_factory=set[str])

    async def delete_prefix(self, prefix: str) -> None:
        if self.sessions.is_in_transaction:
            self.has_open_transaction = True
        self.sessions.events.append(f"s3:{prefix}")
        if prefix in self.timeout_on:
            raise TimeoutError("对象存储超时")
        if prefix in self.fail_on:
            raise ObjectStoreError("模拟对象存储故障")
        self.deleted.append(prefix)


def _options(
    *,
    interval_s: float = 1.0,
    batch_size: int = retention.SWEEP_BATCH_SIZE,
    sweep_budget_s: float = retention.DEFAULT_SWEEP_BUDGET_S,
) -> RetentionOptions:
    return RetentionOptions(
        keep_per_pipeline=20,
        retention_days=90,
        stale_minutes=60,
        interval_s=interval_s,
        batch_size=batch_size,
        sweep_budget_s=sweep_budget_s,
    )


def _stale_run(
    run_id: uuid.UUID, heartbeat_at: datetime, *, status: str = "running"
) -> ModelingRun:
    return ModelingRun(
        id=run_id,
        pipeline_id=uuid.uuid4(),
        status=status,
        trigger="manual",
        graph_snapshot={},
        heartbeat_at=heartbeat_at,
        started_at=heartbeat_at - timedelta(minutes=5),
        publication_status="pending",
    )


async def test_modeling_retention_skips_sweep_without_lease() -> None:
    """非 leader（或 Redis 不可达）不得开启会话也不得删对象。"""
    sessions = RecordingSessions()
    lease = FakeLease(is_grantable=False)
    loop = ModelingRetention(
        sessions=cast(Sessions, sessions),
        options=_options(),
        lease=cast(Lease, lease),
        store=cast(ObjectStore, TrackingStore(sessions)),
    )
    await loop.tick()
    assert loop.is_leader is False
    assert sessions.opened == 0
    assert lease.ledger == ["acquire"]


async def test_modeling_retention_releases_lease_only_when_held() -> None:
    """仅持有租约时主动让位，且让位后不再是 leader。"""
    sessions = RecordingSessions()
    lease = FakeLease(is_grantable=True)
    loop = ModelingRetention(
        sessions=cast(Sessions, sessions),
        options=_options(),
        lease=cast(Lease, lease),
    )
    await loop.release()
    assert "release" not in lease.ledger

    async def no_work(*_args: object, **_kwargs: object) -> int:
        return 0

    original_reap = retention.reap_stale
    original_sweep = retention.sweep_expired
    retention.reap_stale = cast(Any, no_work)
    retention.sweep_expired = cast(Any, no_work)
    try:
        await loop.tick()
        assert loop.is_leader is True
        await loop.release()
        assert loop.is_leader is False
        assert lease.ledger.count("release") == 1
    finally:
        retention.reap_stale = original_reap
        retention.sweep_expired = original_sweep


async def test_modeling_retention_renew_or_die_stops_immediately(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """续约失败立刻交回 leader 身份并不再执行清理（renew-or-die）。"""
    sessions = RecordingSessions()
    lease = FakeLease(is_grantable=True, is_renewable=True)
    loop = ModelingRetention(
        sessions=cast(Sessions, sessions),
        options=_options(),
        lease=cast(Lease, lease),
    )
    calls: list[str] = []

    async def fake_reap(*_args: object, **_kwargs: object) -> int:
        calls.append("reap")
        return 0

    async def fake_sweep(*_args: object, **_kwargs: object) -> int:
        calls.append("sweep")
        return 0

    monkeypatch.setattr(retention, "reap_stale", fake_reap)
    monkeypatch.setattr(retention, "sweep_expired", fake_sweep)
    await loop.tick()
    assert calls == ["reap", "sweep"]
    assert loop.is_leader is True

    lease.is_renewable = False
    await loop.tick()
    assert loop.is_leader is False
    assert calls == ["reap", "sweep"]


async def test_modeling_retention_stop_wakes_sleeping_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """收到 stop 后立刻唤醒休眠循环，不能傻等一天把关停拖过宽限期。"""
    sessions = RecordingSessions()
    lease = FakeLease(is_grantable=False)
    loop = ModelingRetention(
        sessions=cast(Sessions, sessions),
        options=_options(interval_s=86_400.0),
        lease=cast(Lease, lease),
    )
    ticked = asyncio.Event()
    original_tick = loop.tick

    async def traced_tick() -> None:
        await original_tick()
        ticked.set()

    monkeypatch.setattr(loop, "tick", traced_tick)
    task = asyncio.create_task(loop.run())
    try:
        await asyncio.wait_for(ticked.wait(), timeout=2.0)
    finally:
        loop.stop()
    await asyncio.wait_for(task, timeout=2.0)
    assert task.done()


async def test_modeling_retention_stops_on_budget_and_handles_stop_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """时长预算耗尽或收到 stop 信号时提前收手并记录告警。"""
    sessions = RecordingSessions()
    lease = FakeLease(is_grantable=True, is_renewable=True)
    loop = ModelingRetention(
        sessions=cast(Sessions, sessions),
        options=_options(sweep_budget_s=0.0),
        lease=cast(Lease, lease),
    )
    warnings: list[str] = []
    monkeypatch.setattr(
        retention._logger,  # pyright: ignore[reportPrivateUsage]
        "warning",
        lambda event, *_a, **_kw: warnings.append(event),
    )

    async def fake_reap(*_args: object, **_kwargs: object) -> int:
        return 0

    monkeypatch.setattr(retention, "reap_stale", fake_reap)
    await loop.tick()
    assert "modeling_retention_budget_exhausted" in warnings
    loop.stop()
    assert (
        await loop._can_continue() is False
    )  # pyright: ignore[reportPrivateUsage]


async def test_reap_stale_batches_transactions_and_sets_pg_statement_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """陈旧运行小批提交，PostgreSQL 事务内设 `SET LOCAL statement_timeout`。"""
    old = datetime.now(UTC) - timedelta(hours=3)
    ids = [uuid.uuid4() for _ in range(5)]
    runs = {run_id: _stale_run(run_id, old) for run_id in ids}
    runs[ids[2]] = _stale_run(ids[2], old, status="succeeded")
    sessions = RecordingSessions(dialect_name="postgresql")
    batch_sizes: list[int] = []

    async def fake_stale_ids(
        _session: object, *, before: datetime, limit: int
    ) -> list[uuid.UUID]:
        del before, limit
        return list(ids)

    async def fake_list_for_update(
        _session: object, batch: list[uuid.UUID]
    ) -> list[ModelingRun]:
        batch_sizes.append(len(batch))
        return [runs[item] for item in batch]

    monkeypatch.setattr(retention.run_crud, "stale_ids", fake_stale_ids)
    monkeypatch.setattr(
        retention.run_crud, "list_for_update", fake_list_for_update
    )
    reaped = await reap_stale(
        cast(Sessions, sessions), options=_options(batch_size=2)
    )
    assert reaped == 4
    assert batch_sizes == [2, 2, 1]
    assert sessions.opened == 4
    timeout_sqls = [
        sql
        for sql in sessions.statements
        if "SET LOCAL statement_timeout" in sql
    ]
    assert len(timeout_sqls) >= 3
    assert runs[ids[2]].status == "succeeded"


async def test_reap_stale_stops_when_guard_rejects_next_batch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """批间守卫拒绝（如丢租约或停机）时立即停止下一批回收。"""
    old = datetime.now(UTC) - timedelta(hours=3)
    ids = [uuid.uuid4() for _ in range(4)]
    runs = {run_id: _stale_run(run_id, old) for run_id in ids}
    sessions = RecordingSessions(dialect_name="sqlite")

    async def fake_stale_ids(*_a: object, **_kw: object) -> list[uuid.UUID]:
        return list(ids)

    async def fake_list_for_update(
        _session: object, batch: list[uuid.UUID]
    ) -> list[ModelingRun]:
        return [runs[item] for item in batch]

    async def stop_now() -> bool:
        return False

    monkeypatch.setattr(retention.run_crud, "stale_ids", fake_stale_ids)
    monkeypatch.setattr(
        retention.run_crud, "list_for_update", fake_list_for_update
    )
    reaped = await reap_stale(
        cast(Sessions, sessions),
        options=_options(batch_size=2),
        should_continue=stop_now,
    )
    assert reaped == 2


async def test_reap_stale_skips_set_local_on_sqlite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """SQLite L1 单测跳过 PostgreSQL 专属 `SET LOCAL statement_timeout`。"""
    old = datetime.now(UTC) - timedelta(hours=3)
    run_id = uuid.uuid4()
    run = _stale_run(run_id, old)
    sessions = RecordingSessions(dialect_name="sqlite")

    async def fake_stale_ids(*_a: object, **_kw: object) -> list[uuid.UUID]:
        return [run_id]

    async def fake_list_for_update(
        _session: object, _batch: list[uuid.UUID]
    ) -> list[ModelingRun]:
        return [run]

    monkeypatch.setattr(retention.run_crud, "stale_ids", fake_stale_ids)
    monkeypatch.setattr(
        retention.run_crud, "list_for_update", fake_list_for_update
    )
    reaped = await reap_stale(cast(Sessions, sessions), options=_options())
    assert reaped == 1
    assert sessions.statements == []


async def test_sweep_expired_commits_small_batches_and_cleans_s3_outside_tx(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """过期清理分小批提交、批量删明细、设 PG 超时，且 S3 清理严格在事务外。"""
    expired_pool = [uuid.uuid4() for _ in range(5)]
    detail_pool = [uuid.uuid4() for _ in range(3)]
    sessions = RecordingSessions(dialect_name="postgresql")
    store = TrackingStore(
        sessions=sessions,
        fail_on={run_prefix(str(expired_pool[1]))},
        timeout_on={run_prefix(str(detail_pool[0]))},
    )
    bulk_detail_batches: list[list[uuid.UUID]] = []

    async def fake_expired_ids(
        _session: object, *, before: datetime, limit: int
    ) -> list[uuid.UUID]:
        del before
        return expired_pool[:limit]

    async def fake_delete_by_ids(
        _session: object, run_ids: list[uuid.UUID]
    ) -> int:
        for item in run_ids:
            expired_pool.remove(item)
        return len(run_ids)

    async def fake_deployed(*_args: object) -> frozenset[uuid.UUID]:
        return frozenset()

    async def fake_detail_ids(
        _session: object,
        *,
        before: datetime,
        exclude: frozenset[uuid.UUID],
        limit: int,
    ) -> list[uuid.UUID]:
        del before, exclude
        return detail_pool[:limit]

    async def fake_delete_by_runs(
        _session: object, run_ids: list[uuid.UUID]
    ) -> int:
        bulk_detail_batches.append(list(run_ids))
        for item in run_ids:
            detail_pool.remove(item)
        return len(run_ids) * 2

    monkeypatch.setattr(retention.run_crud, "expired_ids", fake_expired_ids)
    monkeypatch.setattr(retention.run_crud, "delete_by_ids", fake_delete_by_ids)
    monkeypatch.setattr(
        retention.model_version_crud, "deployed_run_ids", fake_deployed
    )
    monkeypatch.setattr(
        retention.run_crud, "expired_detail_ids", fake_detail_ids
    )
    monkeypatch.setattr(
        retention.node_run_crud, "delete_by_runs", fake_delete_by_runs
    )

    removed = await sweep_expired(
        cast(Sessions, sessions),
        options=_options(batch_size=2),
        store=cast(ObjectStore, store),
    )
    assert removed == 5
    assert sessions.opened == 5
    assert [len(batch) for batch in bulk_detail_batches] == [2, 1]
    assert store.has_open_transaction is False
    # 8 个前缀中 1 个模拟 S3 异常、1 个模拟超时，其余 6 个正常删除且流程不中断
    assert len(store.deleted) == 6
    timeout_sqls = [
        sql
        for sql in sessions.statements
        if "SET LOCAL statement_timeout" in sql
    ]
    assert len(timeout_sqls) == 5


async def test_sweep_expired_handles_empty_zero_deleted_and_past_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """无过期行、删除数为零或预算耗尽时安全收工，不空转。"""
    sessions = RecordingSessions(dialect_name="sqlite")
    store = TrackingStore(sessions=sessions)
    expired_id = uuid.uuid4()
    detail_id = uuid.uuid4()

    async def one_expired(*_a: object, **_kw: object) -> list[uuid.UUID]:
        return [expired_id]

    async def zero_deleted(*_a: object, **_kw: object) -> int:
        return 0

    async def empty_deployed(*_a: object) -> frozenset[uuid.UUID]:
        return frozenset()

    async def one_detail(*_a: object, **_kw: object) -> list[uuid.UUID]:
        return [detail_id]

    monkeypatch.setattr(retention.run_crud, "expired_ids", one_expired)
    monkeypatch.setattr(retention.run_crud, "delete_by_ids", zero_deleted)
    monkeypatch.setattr(
        retention.model_version_crud, "deployed_run_ids", empty_deployed
    )
    monkeypatch.setattr(retention.run_crud, "expired_detail_ids", one_detail)
    monkeypatch.setattr(retention.node_run_crud, "delete_by_runs", zero_deleted)
    assert (
        await sweep_expired(
            cast(Sessions, sessions),
            options=_options(batch_size=1),
            store=cast(ObjectStore, store),
        )
        == 0
    )
    assert store.deleted == []

    # 预算已耗尽时，对象清理直接返回 False 不再发 S3 请求
    past = asyncio.get_running_loop().time() - 1.0
    assert (
        await retention._drop_artifacts(  # pyright: ignore[reportPrivateUsage]
            cast(ObjectStore, store), [expired_id], deadline_s=past
        )
        is False
    )
    assert (
        await retention._drop_artifacts(  # pyright: ignore[reportPrivateUsage]
            None, [expired_id]
        )
        is True
    )


async def test_sweep_expired_stops_mid_batches_when_guard_cancels(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """批间守卫在批次中途返回 False 时立刻中止后续批次。"""
    expired_pool = [uuid.uuid4() for _ in range(4)]
    detail_pool = [uuid.uuid4() for _ in range(4)]
    sessions = RecordingSessions(dialect_name="sqlite")
    store = TrackingStore(sessions=sessions)

    async def fake_expired(
        _s: object, *, before: datetime, limit: int
    ) -> list[uuid.UUID]:
        del before
        return expired_pool[:limit]

    async def fake_del_runs(_s: object, ids: list[uuid.UUID]) -> int:
        for item in ids:
            expired_pool.remove(item)
        return len(ids)

    async def fake_deployed(*_a: object) -> frozenset[uuid.UUID]:
        return frozenset()

    async def fake_details(
        _s: object,
        *,
        before: datetime,
        exclude: frozenset[uuid.UUID],
        limit: int,
    ) -> list[uuid.UUID]:
        del before, exclude
        return detail_pool[:limit]

    async def fake_del_nodes(_s: object, ids: list[uuid.UUID]) -> int:
        for item in ids:
            detail_pool.remove(item)
        return len(ids)

    async def stop_after_first() -> bool:
        return False

    monkeypatch.setattr(retention.run_crud, "expired_ids", fake_expired)
    monkeypatch.setattr(retention.run_crud, "delete_by_ids", fake_del_runs)
    monkeypatch.setattr(
        retention.model_version_crud, "deployed_run_ids", fake_deployed
    )
    monkeypatch.setattr(retention.run_crud, "expired_detail_ids", fake_details)
    monkeypatch.setattr(
        retention.node_run_crud, "delete_by_runs", fake_del_nodes
    )

    removed = await sweep_expired(
        cast(Sessions, sessions),
        options=_options(batch_size=2),
        store=cast(ObjectStore, store),
        should_continue=stop_after_first,
    )
    assert removed == 2
    assert len(detail_pool) == 4

    # 验证明细批间也能被 deadline 中断
    past = asyncio.get_running_loop().time() - 1.0
    await retention._sweep_expired_details(  # pyright: ignore[reportPrivateUsage]
        cast(Sessions, sessions),
        before=datetime.now(UTC),
        batch_size=2,
        store=cast(ObjectStore, store),
        deadline_s=past,
        should_continue=None,
    )
    assert len(detail_pool) == 2


async def test_crud_bulk_helpers_handle_empty_and_non_empty_ids() -> None:
    """`list_for_update` 与 `delete_by_runs` 空列表不发 SQL，非空批量下发。"""
    statements: list[str] = []
    events: list[str] = []
    run_id = uuid.uuid4()
    sample = _stale_run(run_id, datetime.now(UTC))
    session = RecordingSession(
        dialect_name="postgresql",
        statements=statements,
        events=events,
        result=_ScalarResult(items=[sample], rowcount=3),
    )
    assert await run_crud.list_for_update(cast(AsyncSession, session), []) == []
    assert (
        await node_run_crud.delete_by_runs(cast(AsyncSession, session), []) == 0
    )
    assert statements == []

    rows = await run_crud.list_for_update(cast(AsyncSession, session), [run_id])
    deleted = await node_run_crud.delete_by_runs(
        cast(AsyncSession, session), [run_id]
    )
    assert rows == [sample]
    assert deleted == 3
    assert len(statements) == 2


def test_worker_wires_modeling_retention_with_its_own_lease() -> None:
    """`build_modeling_retention` 注入独立单活租约，且租约 TTL 大于清理周期。"""
    settings = build_settings()
    container = build_container([], settings=settings)
    built = worker.build_modeling_retention(container)
    assert hasattr(built, "release")
    ttl_s = container_module._ttl_of(  # pyright: ignore[reportPrivateUsage]
        settings, container_module.MODELING_RETENTION_LEASE_KEY
    )
    assert ttl_s == container_module.MODELING_RETENTION_LEASE_TTL_S
    assert ttl_s > worker._DAY_S
