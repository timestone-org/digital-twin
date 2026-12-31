"""覆盖空调日增量调度/消费循环（ac_daily_worker）与点位语义索引循环（point_index_worker）。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient, Database
from lib.errors import DependencyUnavailable
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.services import (
    point_index_worker as index_mod,
)
from platform_server.apps.collect.services.point_embedding import PointSessions
from platform_server.apps.collect.services.point_index_worker import (
    PointIndexWorker,
)
from platform_server.apps.hvac.services import ac_daily_queue
from platform_server.apps.hvac.services import ac_daily_worker as daily_mod
from platform_server.apps.hvac.services.ac_daily_worker import (
    DailyConsumer,
    DailyConsumerOptions,
    DailyScheduler,
    SchedulerOptions,
)
from platform_server.apps.hvac.services.ac_startup_daily import (
    DAILY_RUN_APPENDED,
    DailyRun,
)
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
)
from platform_server.lease import Lease

# 测试消费组配置
GROUP = StreamGroup(stream="hvac:daily", group="workers", consumer="w-1")


class _StubDatabase:
    """模拟异步数据库会话上下文桩。"""

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """产出占位会话对象。"""
        yield cast(AsyncSession, object())


class _StubLease:
    """模拟租约获取、续租与释放的测试桩。"""

    def __init__(self, *, acquire: list[bool], renew: list[bool]) -> None:
        """初始化预设的获取与续租结果队列。

        Args: acquire, renew。
        """
        self._acquire = list(acquire)
        self._renew = list(renew)
        self.released = 0

    async def acquire(self) -> bool:
        """弹出下一次获取结果。"""
        return self._acquire.pop(0) if self._acquire else False

    async def renew(self) -> bool:
        """弹出下一次续租结果。"""
        return self._renew.pop(0) if self._renew else False

    async def release(self) -> None:
        """累加释放次数。"""
        self.released += 1


class _StubStream:
    """模拟消息流发布、认领、读取与确认的测试桩。"""

    def __init__(
        self,
        *,
        claimed: list[list[StreamEntry]] | None = None,
        read: list[list[StreamEntry] | Exception] | None = None,
    ) -> None:
        """初始化预设的认领与读取结果队列。

        Args: claimed, read。
        """
        self.ensured = 0
        self.published: list[dict[str, str]] = []
        self.acked: list[str] = []
        self._claimed = list(claimed or [])
        self._read = list(read or [])

    async def ensure_group(self, _target: StreamGroup) -> None:
        """记录建组调用次数。

        Args: _target。
        """
        self.ensured += 1

    async def publish(self, _stream: str, fields: dict[str, str]) -> str:
        """记录发布消息并返回模拟消息 ID。

        Args: _stream, fields。
        """
        self.published.append(fields)
        return f"msg-{len(self.published)}"

    async def claim_stale(
        self, _target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """弹出下一批认领条目。

        Args: _target, min_idle_ms, count。
        """
        del min_idle_ms, count
        return self._claimed.pop(0) if self._claimed else []

    async def read_group(
        self, _target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """弹出下一批读取条目或抛出预设异常。

        Args: _target, count, block_ms。
        """
        del count, block_ms
        if not self._read:
            return []
        nxt = self._read.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    async def ack(self, _target: StreamGroup, entry_id: str) -> None:
        """记录已确认的条目 ID。

        Args: _target, entry_id。
        """
        self.acked.append(entry_id)


async def test_daily_scheduler_lease_enqueue_and_lifecycle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验日增量调度器的租约获取、入队、续租与释放行为。

    Args: monkeypatch。
    """
    room_id, shutdown_only = uuid.uuid4(), uuid.uuid4()
    startup_queue: list[list[uuid.UUID]] = [[], [room_id]]
    shutdown_queue: list[list[uuid.UUID]] = [[], [room_id, shutdown_only]]

    async def fake_startup(_session: AsyncSession) -> list[uuid.UUID]:
        return startup_queue.pop(0) if startup_queue else []

    async def fake_shutdown(_session: AsyncSession) -> list[uuid.UUID]:
        return shutdown_queue.pop(0) if shutdown_queue else []

    days = [date(2026, 4, 15), date(2026, 4, 15), date(2026, 4, 16)]
    monkeypatch.setattr(daily_mod, "rooms_with_current_batch", fake_startup)
    monkeypatch.setattr(
        daily_mod, "rooms_with_current_shutdown_batch", fake_shutdown
    )
    monkeypatch.setattr(
        daily_mod, "local_today", lambda _tz, **_kwargs: days.pop(0)
    )

    stream = _StubStream()
    lease = _StubLease(acquire=[False, True], renew=[True, True, False])
    scheduler = DailyScheduler(
        database=cast(Database, _StubDatabase()),
        stream=cast(StreamLike, stream),
        lease=cast(Lease, lease),
        options=SchedulerOptions(
            target=GROUP, interval_s=0.01, timezone="Asia/Shanghai"
        ),
    )

    await scheduler.release()
    assert lease.released == 0
    await scheduler.tick()
    assert not scheduler.is_leader
    await scheduler.tick()
    assert scheduler.is_leader
    assert stream.published == []
    await scheduler.tick()
    await scheduler.tick()
    assert len(stream.published) == 2
    await scheduler.tick()
    assert not scheduler.is_leader
    scheduler._is_leader = True
    await scheduler.release()
    assert lease.released == 1


async def test_daily_scheduler_run_catches_errors_and_stops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验调度循环捕获异常并支持停止与排空。

    Args: monkeypatch。
    """
    lease = _StubLease(acquire=[True], renew=[])
    scheduler = DailyScheduler(
        database=cast(Database, _StubDatabase()),
        stream=cast(StreamLike, _StubStream()),
        lease=cast(Lease, lease),
        options=SchedulerOptions(
            target=GROUP, interval_s=0.01, timezone="Asia/Shanghai"
        ),
    )
    calls = 0

    async def boom() -> None:
        """触发停止并抛出模拟异常。"""
        nonlocal calls
        calls += 1
        scheduler.stop()
        raise RuntimeError("transient")

    monkeypatch.setattr(scheduler, "tick", boom)
    await scheduler.run()
    await scheduler.drain(0.05)
    assert calls == 1


def _consumer(stream: _StubStream) -> DailyConsumer:
    """构造测试用日增量消费者。

    Args: stream。
    """
    return DailyConsumer(
        database=cast(Database, _StubDatabase()),
        stream=cast(StreamLike, stream),
        context=cast(ExtractionContext, object()),
        options=DailyConsumerOptions(
            target=GROUP,
            prefetch=4,
            block_ms=1,
            claim_idle_ms=100,
            run_timeout_s=1.0,
            timezone="Asia/Shanghai",
        ),
    )


async def test_daily_consumer_claims_handles_skips_errors_and_drains(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验日增量消费者的认领、处理、跳过、错误处理与排空流程。

    Args: monkeypatch。
    """
    valid = ac_daily_queue.build(uuid.uuid4(), date(2026, 4, 15))
    entries = [
        StreamEntry(entry_id="1-0", fields={"envelope_version": "bad"}),
        StreamEntry(entry_id="2-0", fields=valid.to_fields()),
        StreamEntry(entry_id="3-0", fields=valid.to_fields()),
        StreamEntry(entry_id="4-0", fields=valid.to_fields()),
    ]
    outcomes: list[DailyRun | Exception] = [
        DailyRun(outcome=DAILY_RUN_APPENDED, appended=2, replaced=1),
        DailyRun(outcome="skipped", reason="fingerprint_mismatch"),
        RuntimeError("extract crash"),
    ]

    async def fake_append(*_args: object, **_kwargs: object) -> DailyRun:
        """返回预设的日增量执行结果或抛出异常。

        Args: _args, _kwargs。
        """
        item = outcomes.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    monkeypatch.setattr(daily_mod, "append_day", fake_append)
    stream = _StubStream(
        claimed=[entries[:2]],
        read=[DependencyUnavailable("redis down"), entries[2:]],
    )
    consumer = _consumer(stream)
    for _ in range(3):
        await consumer._tick()
    assert stream.acked == ["1-0", "2-0", "3-0", "4-0"]

    consumer.stop()
    await consumer.run()
    assert stream.ensured == 1
    consumer._idle.clear()
    await consumer.drain(0.01)


async def test_point_index_worker_skips_when_no_profile(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验无向量配置时点位索引任务跳过执行。

    Args: monkeypatch。
    """
    worker = PointIndexWorker(
        database=cast(PointSessions, _StubDatabase()), ai=None
    )

    async def no_profile(_ai: object) -> None:
        """返回空配置占位。

        Args: _ai。
        """
        return None  # noqa: RET501  # 测试桩

    monkeypatch.setattr(index_mod, "load_profile", no_profile)
    assert await worker.run_once() == 0
    worker._idle.clear()
    await worker.drain(0.01)


async def test_point_index_worker_run_once_success_and_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验点位索引单轮执行的空批、成功与失败分支。Args: monkeypatch。"""
    worker = PointIndexWorker(
        database=cast(PointSessions, _StubDatabase()), ai=None
    )
    pending_calls: list[list[Any]] = [
        [],
        [SimpleNamespace(content="供水温度")],
        [SimpleNamespace(content="回水温度")],
    ]
    saved: list[list[Any]] = []
    embed_results: list[list[list[float]] | Exception] = [
        [[0.1, 0.2]],
        RuntimeError("embed down"),
    ]

    async def ok_profile(_ai: object) -> Any:
        """返回有效的模拟配置。Args: _ai。"""
        return SimpleNamespace(signature="sig-1")

    async def ready_state(
        _session: AsyncSession,
        _profile: Any,
        *,
        should_bootstrap: bool = False,
        vector_session: AsyncSession | None = None,
        vector_client: AsyncMilvusClient | None = None,
    ) -> Any:
        """返回就绪的索引运行态。

        Args: _session, _profile, should_bootstrap, vector_session,
            vector_client。
        """
        del should_bootstrap, vector_session, vector_client
        return SimpleNamespace(
            active_signature="sig-1",
            storage_signature="sig-1",
            rebuild_epoch=0,
            is_rebuild_required=False,
        )

    async def fake_pending(
        _s: AsyncSession,
        _sig: str,
        *,
        vector_session: AsyncSession | None = None,
        vector_client: AsyncMilvusClient | None = None,
    ) -> list[Any]:
        """返回预设的待嵌入批次。

        Args: _s, _sig, vector_session, vector_client。
        """
        del vector_session, vector_client
        return pending_calls.pop(0)

    async def fake_save(
        _s: AsyncSession,
        _items: Any,
        _sig: str,
        vectors: list[Any],
        *,
        vector_session: AsyncSession | None = None,
        vector_client: AsyncMilvusClient | None = None,
    ) -> None:
        """记录保存的向量结果。

        Args: _s, _items, _sig, vectors, vector_session, vector_client。
        """
        del vector_session, vector_client
        saved.append(vectors)

    async def fake_embed(_p: Any, _texts: list[str]) -> list[list[float]]:
        """返回预设向量或抛出异常。Args: _p, _texts。"""
        nxt = embed_results.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    monkeypatch.setattr(index_mod, "load_profile", ok_profile)
    monkeypatch.setattr(index_mod, "resolve_runtime_state", ready_state)
    monkeypatch.setattr(point_semantic, "pending", fake_pending)
    monkeypatch.setattr(point_semantic, "save_many", fake_save)
    monkeypatch.setattr(index_mod, "embed_texts", fake_embed)

    assert await worker.run_once() == 0
    assert await worker.run_once() == 1
    with pytest.raises(RuntimeError):
        await worker.run_once()
    assert saved == [[[0.1, 0.2]], [None]]


async def test_point_index_worker_pauses_when_rebuild_is_required(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验待重建状态下点位索引任务暂停读取待嵌入批次。

    Args: monkeypatch。
    """
    worker = PointIndexWorker(
        database=cast(PointSessions, _StubDatabase()), ai=None
    )

    async def ok_profile(_ai: object) -> Any:
        """返回新的模拟配置。

        Args: _ai。
        """
        return SimpleNamespace(signature="sig-new")

    async def needs_rebuild(
        _session: AsyncSession,
        _profile: Any,
        *,
        should_bootstrap: bool = False,
        vector_session: AsyncSession | None = None,
        vector_client: AsyncMilvusClient | None = None,
    ) -> Any:
        """返回需要重建的索引运行态。

        Args: _session, _profile, should_bootstrap, vector_session,
            vector_client。
        """
        del should_bootstrap, vector_session, vector_client
        return SimpleNamespace(
            active_signature="sig-old",
            storage_signature="sig-old",
            rebuild_epoch=0,
            is_rebuild_required=True,
        )

    async def should_not_query(
        _session: AsyncSession,
        _sig: str,
        *,
        vector_session: AsyncSession | None = None,
        vector_client: AsyncMilvusClient | None = None,
    ) -> list[Any]:
        """断言待重建期间不触发待处理查询。

        Args: _session, _sig, vector_session, vector_client。
        """
        del vector_session, vector_client
        raise AssertionError("待重建状态下不应读取待嵌入批次")

    monkeypatch.setattr(index_mod, "load_profile", ok_profile)
    monkeypatch.setattr(index_mod, "resolve_runtime_state", needs_rebuild)
    monkeypatch.setattr(point_semantic, "pending", should_not_query)

    assert await worker.run_once() == 0


async def test_point_index_worker_run_loop_survives_batch_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验索引主循环在批次异常后继续执行直至停止。

    Args: monkeypatch。
    """
    worker = PointIndexWorker(
        database=cast(PointSessions, _StubDatabase()), ai=None
    )
    monkeypatch.setattr(index_mod, "INDEX_INTERVAL_S", 0.01)
    calls = 0

    async def fail_then_stop() -> int:
        """模拟失败并在第二次调用时停止任务。"""
        nonlocal calls
        calls += 1
        if calls >= 2:
            worker.stop()
        raise RuntimeError("boom")

    monkeypatch.setattr(worker, "run_once", fail_then_stop)
    await worker.run()
    assert calls == 2
