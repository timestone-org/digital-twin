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

from lib.db import Database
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

GROUP = StreamGroup(stream="hvac:daily", group="workers", consumer="w-1")


class _StubDatabase:
    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        yield cast(AsyncSession, object())


class _StubLease:
    def __init__(self, *, acquire: list[bool], renew: list[bool]) -> None:
        self._acquire = list(acquire)
        self._renew = list(renew)
        self.released = 0

    async def acquire(self) -> bool:
        return self._acquire.pop(0) if self._acquire else False

    async def renew(self) -> bool:
        return self._renew.pop(0) if self._renew else False

    async def release(self) -> None:
        self.released += 1


class _StubStream:
    def __init__(
        self,
        *,
        claimed: list[list[StreamEntry]] | None = None,
        read: list[list[StreamEntry] | Exception] | None = None,
    ) -> None:
        self.ensured = 0
        self.published: list[dict[str, str]] = []
        self.acked: list[str] = []
        self._claimed = list(claimed or [])
        self._read = list(read or [])

    async def ensure_group(self, _target: StreamGroup) -> None:
        self.ensured += 1

    async def publish(self, _stream: str, fields: dict[str, str]) -> str:
        self.published.append(fields)
        return f"msg-{len(self.published)}"

    async def claim_stale(
        self, _target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        del min_idle_ms, count
        return self._claimed.pop(0) if self._claimed else []

    async def read_group(
        self, _target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        del count, block_ms
        if not self._read:
            return []
        nxt = self._read.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    async def ack(self, _target: StreamGroup, entry_id: str) -> None:
        self.acked.append(entry_id)


async def test_daily_scheduler_lease_enqueue_and_lifecycle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    room_id = uuid.uuid4()
    rooms_queue: list[list[uuid.UUID]] = [[], [room_id]]

    async def fake_rooms(_session: AsyncSession) -> list[uuid.UUID]:
        return rooms_queue.pop(0) if rooms_queue else []

    days = [date(2026, 4, 15), date(2026, 4, 15), date(2026, 4, 16)]

    def fake_today(_tz: str, *, now: object) -> date:
        del now
        return days.pop(0)

    monkeypatch.setattr(daily_mod, "rooms_with_current_batch", fake_rooms)
    monkeypatch.setattr(daily_mod, "local_today", fake_today)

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

    # 拿到租约但无房间 -> 不发布；同一天再次 tick 跳过；跨天后发布一条
    await scheduler.tick()
    assert scheduler.is_leader
    assert stream.published == []
    await scheduler.tick()
    await scheduler.tick()
    assert len(stream.published) == 1

    # 续租失败丢 leader
    await scheduler.tick()
    assert not scheduler.is_leader
    scheduler._is_leader = True
    await scheduler.release()
    assert lease.released == 1


async def test_daily_scheduler_run_catches_errors_and_stops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
        nonlocal calls
        calls += 1
        scheduler.stop()
        raise RuntimeError("transient")

    monkeypatch.setattr(scheduler, "tick", boom)
    await scheduler.run()
    await scheduler.drain(0.05)
    assert calls == 1


def _consumer(stream: _StubStream) -> DailyConsumer:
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
    worker = PointIndexWorker(
        database=cast(PointSessions, _StubDatabase()), ai=None
    )

    async def no_profile(_ai: object) -> None:
        return None

    monkeypatch.setattr(index_mod, "load_profile", no_profile)
    assert await worker.run_once() == 0
    worker._idle.clear()
    await worker.drain(0.01)


async def test_point_index_worker_run_once_success_and_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
        return SimpleNamespace(signature="sig-1")

    async def ready_state(
        _session: AsyncSession, _profile: Any, *, should_bootstrap: bool = False
    ) -> Any:
        del should_bootstrap
        return SimpleNamespace(
            active_signature="sig-1",
            storage_signature="sig-1",
            rebuild_epoch=0,
            is_rebuild_required=False,
        )

    async def fake_pending(_s: AsyncSession, _sig: str) -> list[Any]:
        return pending_calls.pop(0)

    async def fake_save(
        _s: AsyncSession, _items: Any, _sig: str, vectors: list[Any]
    ) -> None:
        saved.append(vectors)

    async def fake_embed(_p: Any, _texts: list[str]) -> list[list[float]]:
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
    worker = PointIndexWorker(
        database=cast(PointSessions, _StubDatabase()), ai=None
    )

    async def ok_profile(_ai: object) -> Any:
        return SimpleNamespace(signature="sig-new")

    async def needs_rebuild(
        _session: AsyncSession, _profile: Any, *, should_bootstrap: bool = False
    ) -> Any:
        del should_bootstrap
        return SimpleNamespace(
            active_signature="sig-old",
            storage_signature="sig-old",
            rebuild_epoch=0,
            is_rebuild_required=True,
        )

    async def should_not_query(_session: AsyncSession, _sig: str) -> list[Any]:
        raise AssertionError("待重建状态下不应读取待嵌入批次")

    monkeypatch.setattr(index_mod, "load_profile", ok_profile)
    monkeypatch.setattr(index_mod, "resolve_runtime_state", needs_rebuild)
    monkeypatch.setattr(point_semantic, "pending", should_not_query)

    assert await worker.run_once() == 0


async def test_point_index_worker_run_loop_survives_batch_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    worker = PointIndexWorker(
        database=cast(PointSessions, _StubDatabase()), ai=None
    )
    monkeypatch.setattr(index_mod, "INDEX_INTERVAL_S", 0.01)
    calls = 0

    async def fail_then_stop() -> int:
        nonlocal calls
        calls += 1
        if calls >= 2:
            worker.stop()
        raise RuntimeError("boom")

    monkeypatch.setattr(worker, "run_once", fail_then_stop)
    await worker.run()
    assert calls == 2
