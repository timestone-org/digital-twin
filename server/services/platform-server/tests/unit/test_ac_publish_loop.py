"""预测下发循环的单活与预算口径。

⚠ renew-or-die 少一步都不行：续不上还继续发，就是两个副本往同一个点位各写
各的，而上位机读到的值在两者之间反复横跳、两边的日志都报成功。
"""

import asyncio
import contextlib
import logging
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime

import pytest

from platform_server.apps.hvac.publications import (
    PUBLISH_STATUS_FAILED,
    PUBLISH_STATUS_OK,
)
from platform_server.apps.hvac.services import (
    ac_publication_service,
    ac_publish_service,
    ac_publish_worker,
)
from platform_server.apps.hvac.services.ac_publish_service import (
    PublishOutcome,
)
from platform_server.apps.hvac.services.ac_publish_worker import (
    PublishLoop,
    PublishLoopOptions,
)
from unit.publish_fakes import FakeLease

INTERVAL_S = 0.01
BUDGET_S = 5.0
MODEL_TIMEOUT_S = 5.0
AT = datetime(2026, 8, 15, tzinfo=UTC)


@dataclass
class SpySessions:
    """记下开过几次会话；本组用例不碰真库。

    ⚠ 计数就是断言本身：非 leader 的那一拍必须**一次都不开**——开了就说明
    我们在没有租约的时候读了库，而下一步就是写点位。
    """

    opened: int = 0

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[None]:
        self.opened += 1
        yield None


@dataclass
class SpyPublisher:
    """替掉两个下发入口，记下问了什么、发了谁。"""

    ready: tuple[uuid.UUID, ...] = ()
    skipped: tuple[ac_publication_service.SkippedModel, ...] = ()
    published: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    failures: dict[uuid.UUID, Exception] = field(
        default_factory=dict[uuid.UUID, Exception]
    )
    statuses: dict[uuid.UUID, str] = field(default_factory=dict[uuid.UUID, str])

    async def due_models(
        self, _session: object
    ) -> ac_publication_service.DueModels:
        return ac_publication_service.DueModels(
            ready=self.ready, skipped=self.skipped
        )

    async def publish_once(
        self,
        _database: object,
        _reader: object,
        _nodes: object,
        *,
        model_id: uuid.UUID,
        inference: object = None,
    ) -> PublishOutcome:
        del inference
        self.published.append(model_id)
        failure = self.failures.get(model_id)
        if failure is not None:
            raise failure
        status = self.statuses.get(model_id, PUBLISH_STATUS_OK)
        return PublishOutcome(
            model_id=model_id,
            status=status,
            published_at=AT,
            items=(),
            error=None if status == PUBLISH_STATUS_OK else "下发面不可达",
        )


@dataclass
class Harness:
    """一套装好的循环与它的假件。"""

    loop: PublishLoop
    lease: FakeLease
    sessions: SpySessions
    publisher: SpyPublisher


def build_harness(
    monkeypatch: pytest.MonkeyPatch,
    *,
    is_grantable: bool = True,
    is_renewable: bool = True,
    budget_s: float = BUDGET_S,
) -> Harness:
    """装一套循环，并把两个下发入口换成 spy。

    Args: monkeypatch, is_grantable, is_renewable, budget_s。
    """
    lease = FakeLease(is_grantable=is_grantable, is_renewable=is_renewable)
    sessions = SpySessions()
    publisher = SpyPublisher()
    monkeypatch.setattr(
        ac_publication_service, "due_models", publisher.due_models
    )
    monkeypatch.setattr(
        ac_publish_service, "publish_once", publisher.publish_once
    )
    # 假件都满足被替代者的最小面，运行期按结构用
    loop = PublishLoop(
        database=sessions,  # type: ignore[arg-type]  # 测试假件
        lease=lease,  # type: ignore[arg-type]  # 测试假件
        reader=None,  # type: ignore[arg-type]  # spy 不会用到它
        nodes=None,  # type: ignore[arg-type]  # 同上
        options=PublishLoopOptions(
            interval_s=INTERVAL_S,
            budget_s=budget_s,
            model_timeout_s=MODEL_TIMEOUT_S,
        ),
    )
    return Harness(
        loop=loop, lease=lease, sessions=sessions, publisher=publisher
    )


async def test_a_tick_without_the_lease_never_touches_the_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """抢不到租约就什么都不做——连库都不读。

    ⚠ 读了库就意味着下一步会写点位，而此刻别的副本正在写同一批。
    """
    harness = build_harness(monkeypatch, is_grantable=False)
    await harness.loop.tick()
    assert harness.loop.is_leader is False
    assert harness.sessions.opened == 0
    assert harness.publisher.published == []


async def test_losing_the_lease_stops_publishing_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """续不上租约立刻判非 leader，这一拍就地收手。"""
    harness = build_harness(monkeypatch, is_renewable=False)
    harness.publisher.ready = (uuid.uuid4(),)
    await harness.loop.tick()
    assert harness.loop.is_leader is True
    assert len(harness.publisher.published) == 1
    await harness.loop.tick()
    assert harness.loop.is_leader is False
    # 第二拍一个都没发：续不上就地收手
    assert len(harness.publisher.published) == 1


async def test_releasing_hands_the_lease_back_only_when_held(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """没持有就不让位——让位会删掉接任者的租约。"""
    harness = build_harness(monkeypatch, is_grantable=False)
    await harness.loop.release()
    assert "release" not in harness.lease.ledger
    granted = build_harness(monkeypatch)
    await granted.loop.tick()
    await granted.loop.release()
    assert "release" in granted.lease.ledger
    assert granted.loop.is_leader is False


async def test_every_ready_model_gets_published_in_one_tick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """预算够用时，该发的一个都不落。"""
    harness = build_harness(monkeypatch)
    wanted = (uuid.uuid4(), uuid.uuid4(), uuid.uuid4())
    harness.publisher.ready = wanted
    await harness.loop.tick()
    assert harness.publisher.published == list(wanted)


async def test_one_failing_model_does_not_stop_the_rest_of_the_tick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """一个模型炸了，同一拍里其余的照发。

    ⚠ 不隔开的话，一个房间没绑数据源就能让全厂的点位一起停在旧值。
    """
    harness = build_harness(monkeypatch)
    doomed, healthy = uuid.uuid4(), uuid.uuid4()
    harness.publisher.ready = (doomed, healthy)
    harness.publisher.failures[doomed] = RuntimeError("这个模型炸了")
    await harness.loop.tick()
    assert harness.publisher.published == [doomed, healthy]


async def test_a_spent_budget_stops_the_tick_instead_of_running_over(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """预算用完就收手，不把这一拍拖进下一拍。

    ⚠ 跑过头会让下一拍从一开始就迟到，而迟到会累积。
    """
    harness = build_harness(monkeypatch, budget_s=0.0)
    harness.publisher.ready = (uuid.uuid4(), uuid.uuid4())
    await harness.loop.tick()
    assert harness.publisher.published == []


async def test_a_slow_room_cannot_use_the_next_rooms_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """慢模型受整拍剩余预算限制，被跳过的房间在下一拍优先。"""
    harness = build_harness(monkeypatch, budget_s=0.1)
    slow, healthy = uuid.uuid4(), uuid.uuid4()
    harness.publisher.ready = (slow, healthy)
    unavailable = asyncio.Event()

    async def publish(
        database: object,
        reader: object,
        nodes: object,
        *,
        model_id: uuid.UUID,
        inference: object = None,
    ) -> PublishOutcome:
        if model_id == slow:
            harness.publisher.published.append(model_id)
            await unavailable.wait()
        return await harness.publisher.publish_once(
            database, reader, nodes, model_id=model_id, inference=inference
        )

    monkeypatch.setattr(ac_publish_service, "publish_once", publish)
    await asyncio.wait_for(harness.loop.tick(), timeout=1)
    assert harness.publisher.published == [slow]
    await asyncio.wait_for(harness.loop.tick(), timeout=1)
    assert harness.publisher.published[:2] == [slow, healthy]


async def test_publish_interval_includes_time_spent_in_the_tick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """发布间隔以每拍开始为准，不把本拍执行用时再加一遍。"""
    harness = build_harness(monkeypatch)
    clock = iter((0.0, 0.004))
    pauses: list[float] = []

    async def pause(delay_s: float) -> None:
        pauses.append(delay_s)
        harness.loop.stop()

    monkeypatch.setattr(ac_publish_worker, "monotonic", lambda: next(clock))
    monkeypatch.setattr(harness.loop, "_pause", pause)
    await harness.loop.run()
    assert pauses == [pytest.approx(INTERVAL_S - 0.004)]


async def test_a_failing_tick_does_not_kill_the_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """一拍出错不许带走整个循环——带走了就再也不续租约，而进程还活着。"""
    harness = build_harness(monkeypatch)
    ticks = 0

    async def exploding() -> None:
        nonlocal ticks
        ticks += 1
        if ticks >= 2:
            harness.loop.stop()
        raise RuntimeError("这一拍炸了")

    harness.loop.tick = exploding  # type: ignore[method-assign]  # 测试注入
    await asyncio.wait_for(harness.loop.run(), timeout=2)
    assert ticks >= 2


async def test_a_failed_write_is_not_logged_as_a_sentinel_write(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """⚠ 点位没写进去时日志不许说「已写哨兵值」：那正是没写进去的反面。"""
    harness = build_harness(monkeypatch)
    model_id = uuid.uuid4()
    harness.publisher.ready = (model_id,)
    harness.publisher.statuses[model_id] = PUBLISH_STATUS_FAILED
    with caplog.at_level(logging.INFO):
        await harness.loop.tick()
    events = [record.getMessage() for record in caplog.records]
    assert "ac_publish_write_failed" in events
    assert "ac_publish_degraded" not in events


async def test_an_unexpected_error_keeps_its_message_in_the_log(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """只记异常类型的话，日志里永远查不出是哪里炸的。"""
    harness = build_harness(monkeypatch)
    doomed = uuid.uuid4()
    harness.publisher.ready = (doomed,)
    harness.publisher.failures[doomed] = RuntimeError("工件读不出来")
    with caplog.at_level(logging.INFO):
        await harness.loop.tick()
    record = next(
        item
        for item in caplog.records
        if item.getMessage() == "ac_publish_model_failed"
    )
    payload: object = record.__dict__["payload"]
    assert "工件读不出来" in str(payload)
