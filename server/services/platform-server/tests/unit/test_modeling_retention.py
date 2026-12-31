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
from unit.wiring_fakes import build_settings


@dataclass
class _Dialect:
    """模拟 SQLAlchemy 方言对象。"""

    name: str


@dataclass
class _Bind:
    """模拟 SQLAlchemy 绑定对象。"""

    dialect: _Dialect


@dataclass
class _ScalarResult:
    """模拟 SQL 查询结果对象。"""

    items: list[object] = field(default_factory=list[object])
    rowcount: int = 0

    def scalars(self) -> "_ScalarResult":
        """返回自身以支持标量结果链式调用。"""
        return self

    def all(self) -> list[object]:
        """返回预设结果列表副本。"""
        return list(self.items)


@dataclass
class RecordingSession:
    """记下执行的语句文本，按方言模拟 PostgreSQL 或 SQLite。"""

    dialect_name: str
    statements: list[str]
    events: list[str]
    result: _ScalarResult = field(default_factory=_ScalarResult)

    def get_bind(self) -> _Bind:
        """返回带预设方言的绑定对象。"""
        return _Bind(dialect=_Dialect(name=self.dialect_name))

    async def execute(self, statement: object, *_args: object) -> _ScalarResult:
        """记录执行的 SQL 语句并返回预设结果。

        Args: statement, _args。
        """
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
        """提供记录事务开闭状态的异步会话上下文。"""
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
        """记录前缀删除调用并模拟超时或故障。

        Args: prefix。
        """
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
    """构造测试用保留期清理配置。

    Args: interval_s, batch_size, sweep_budget_s。
    """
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
    """构造指定状态和心跳时间的测试运行记录。

    Args: run_id, heartbeat_at, status。
    """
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
        """空操作清理桩并返回零。Args: _args, _kwargs。"""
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
    """验证租约续约失败时立刻释放 leader 身份并停止清理。

    Args: monkeypatch。
    """
    sessions = RecordingSessions()
    lease = FakeLease(is_grantable=True, is_renewable=True)
    loop = ModelingRetention(
        sessions=cast(Sessions, sessions),
        options=_options(),
        lease=cast(Lease, lease),
    )
    calls: list[str] = []

    async def fake_reap(*_args: object, **_kwargs: object) -> int:
        """记录陈旧回收调用并返回零。Args: _args, _kwargs。"""
        calls.append("reap")
        return 0

    async def fake_sweep(*_args: object, **_kwargs: object) -> int:
        """记录过期清理调用并返回零。Args: _args, _kwargs。"""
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
    """验证调用停止方法可立即唤醒休眠中的保留期循环。

    Args: monkeypatch。
    """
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
        """执行单轮清理并置位完成事件。"""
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
    """验证时长预算耗尽或收到停止信号时提前结束并记录告警。

    Args: monkeypatch。
    """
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
        """模拟返回零条已回收运行。Args: _args, _kwargs。"""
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
    """验证陈旧运行分批提交并在 PostgreSQL 事务内设置语句超时。

    Args: monkeypatch。
    """
    old = datetime.now(UTC) - timedelta(hours=3)
    ids = [uuid.uuid4() for _ in range(5)]
    runs = {run_id: _stale_run(run_id, old) for run_id in ids}
    runs[ids[2]] = _stale_run(ids[2], old, status="succeeded")
    sessions = RecordingSessions(dialect_name="postgresql")
    batch_sizes: list[int] = []

    async def fake_stale_ids(
        _session: object, *, before: datetime, limit: int
    ) -> list[uuid.UUID]:
        """返回预设的陈旧运行标识。Args: _session, before, limit。"""
        del before, limit
        return list(ids)

    async def fake_list_for_update(
        _session: object, batch: list[uuid.UUID]
    ) -> list[ModelingRun]:
        """记录批大小并返回对应运行对象。Args: _session, batch。"""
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
    """验证批间守卫返回否时停止后续陈旧运行回收批次。

    Args: monkeypatch。
    """
    old = datetime.now(UTC) - timedelta(hours=3)
    ids = [uuid.uuid4() for _ in range(4)]
    runs = {run_id: _stale_run(run_id, old) for run_id in ids}
    sessions = RecordingSessions(dialect_name="sqlite")

    async def fake_stale_ids(*_a: object, **_kw: object) -> list[uuid.UUID]:
        """返回预设的陈旧运行标识。Args: _a, _kw。"""
        return list(ids)

    async def fake_list_for_update(
        _session: object, batch: list[uuid.UUID]
    ) -> list[ModelingRun]:
        """返回指定批次的运行对象。Args: _session, batch。"""
        return [runs[item] for item in batch]

    async def stop_now() -> bool:
        """返回否以触发批间停止。"""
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
    """验证 SQLite 方言下跳过 PostgreSQL 专属语句超时设置。

    Args: monkeypatch。
    """
    old = datetime.now(UTC) - timedelta(hours=3)
    run_id = uuid.uuid4()
    run = _stale_run(run_id, old)
    sessions = RecordingSessions(dialect_name="sqlite")

    async def fake_stale_ids(*_a: object, **_kw: object) -> list[uuid.UUID]:
        """返回单个陈旧运行标识。Args: _a, _kw。"""
        return [run_id]

    async def fake_list_for_update(
        _session: object, _batch: list[uuid.UUID]
    ) -> list[ModelingRun]:
        """返回预设的单个运行对象。Args: _session, _batch。"""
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
    """验证过期清理分批提交、设超时并在事务外删除对象。Args: monkeypatch。"""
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
        """返回待删运行标识。Args: _session, before, limit。"""
        del before
        return expired_pool[:limit]

    async def fake_delete_by_ids(
        _session: object, run_ids: list[uuid.UUID]
    ) -> int:
        """删除指定运行标识。Args: _session, run_ids。"""
        for item in run_ids:
            expired_pool.remove(item)
        return len(run_ids)

    async def fake_deployed(*_args: object) -> frozenset[uuid.UUID]:
        """返回已部署运行集合。Args: _args。"""
        return frozenset()

    async def fake_detail_ids(
        _session: object,
        *,
        before: datetime,
        exclude: frozenset[uuid.UUID],
        limit: int,
    ) -> list[uuid.UUID]:
        """返回待删明细运行标识。Args: _session, before, exclude, limit。"""
        del before, exclude
        return detail_pool[:limit]

    async def fake_delete_by_runs(
        _session: object, run_ids: list[uuid.UUID]
    ) -> int:
        """记录批次并删除明细。Args: _session, run_ids。"""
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
    """验证无过期行、零删除或预算耗尽时安全结束清理。

    Args: monkeypatch。
    """
    sessions = RecordingSessions(dialect_name="sqlite")
    store = TrackingStore(sessions=sessions)
    expired_id = uuid.uuid4()
    detail_id = uuid.uuid4()

    async def one_expired(*_a: object, **_kw: object) -> list[uuid.UUID]:
        """返回单个过期运行标识。Args: _a, _kw。"""
        return [expired_id]

    async def zero_deleted(*_a: object, **_kw: object) -> int:
        """模拟返回零条删除记录。Args: _a, _kw。"""
        return 0

    async def empty_deployed(*_a: object) -> frozenset[uuid.UUID]:
        """返回空的已部署运行集合。Args: _a。"""
        return frozenset()

    async def one_detail(*_a: object, **_kw: object) -> list[uuid.UUID]:
        """返回单个明细运行标识。Args: _a, _kw。"""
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
    """验证批间守卫返回否或截止时间已过时中止后续批次。Args: monkeypatch。"""
    expired_pool = [uuid.uuid4() for _ in range(4)]
    detail_pool = [uuid.uuid4() for _ in range(4)]
    sessions = RecordingSessions(dialect_name="sqlite")
    store = TrackingStore(sessions=sessions)

    async def fake_expired(
        _s: object, *, before: datetime, limit: int
    ) -> list[uuid.UUID]:
        """返回待删运行标识。Args: _s, before, limit。"""
        del before
        return expired_pool[:limit]

    async def fake_del_runs(_s: object, ids: list[uuid.UUID]) -> int:
        """移除指定运行标识。Args: _s, ids。"""
        for item in ids:
            expired_pool.remove(item)
        return len(ids)

    async def fake_deployed(*_a: object) -> frozenset[uuid.UUID]:
        """返回已部署运行集合。Args: _a。"""
        return frozenset()

    async def fake_details(
        _s: object,
        *,
        before: datetime,
        exclude: frozenset[uuid.UUID],
        limit: int,
    ) -> list[uuid.UUID]:
        """返回待删明细运行标识。Args: _s, before, exclude, limit。"""
        del before, exclude
        return detail_pool[:limit]

    async def fake_del_nodes(_s: object, ids: list[uuid.UUID]) -> int:
        """移除指定明细运行标识。Args: _s, ids。"""
        for item in ids:
            detail_pool.remove(item)
        return len(ids)

    async def stop_after_first() -> bool:
        """返回否以中止后续批次。"""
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


async def test_worker_wires_modeling_retention_with_its_own_lease() -> None:
    """`build_modeling_retention` 注入独立单活租约，且租约 TTL 大于清理周期。"""
    settings = build_settings()
    container = container_module.build_container(settings)
    try:
        built = worker.build_modeling_retention(container)
        assert hasattr(built, "release")
        lease = container.require_worker_leases().modeling_retention
        assert isinstance(lease, container_module.RedisLease)
        assert lease._ttl_s == container_module.MODELING_RETENTION_LEASE_TTL_S
        assert lease._ttl_s > worker._DAY_S
    finally:
        await container.close()
