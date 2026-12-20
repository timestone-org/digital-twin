"""预测下发循环的单活租约与预算控制单元测试。"""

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

INTERVAL_S = 0.01  # 单测发布循环间隔秒数
BUDGET_S = 5.0  # 单测单拍默认预算秒数
MODEL_TIMEOUT_S = 5.0  # 单测单模型超时秒数
AT = datetime(2026, 8, 15, tzinfo=UTC)  # 单测固定时间戳


@dataclass
class SpySessions:
    """记录模拟会话打开次数的测试桩。"""

    opened: int = 0

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[None]:
        """进入一次模拟会话并累计打开次数。"""
        self.opened += 1
        yield None


@dataclass
class SpyPublisher:
    """记录发布查询与下发调用的测试桩。"""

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
        """返回预置的待发布与跳过模型列表。

        Args: _session。
        """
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
        """记录发布请求并返回预置结果或抛出预置异常。

        Args: _database, _reader, _nodes, model_id, inference。
        """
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
    """封装待测发布循环及其关联测试桩。"""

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
    """构造发布循环测试套件并替换下发入口。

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
    """验证抢不到租约时不访问数据库也不触发发布。

    Args: monkeypatch。
    """
    harness = build_harness(monkeypatch, is_grantable=False)
    await harness.loop.tick()
    assert harness.loop.is_leader is False
    assert harness.sessions.opened == 0
    assert harness.publisher.published == []


async def test_losing_the_lease_stops_publishing_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证续租失败后立即丧失 leader 身份并停止本拍发布。

    Args: monkeypatch。
    """
    harness = build_harness(monkeypatch, is_renewable=False)
    harness.publisher.ready = (uuid.uuid4(),)
    await harness.loop.tick()
    assert harness.loop.is_leader is True
    assert len(harness.publisher.published) == 1
    await harness.loop.tick()
    assert harness.loop.is_leader is False
    assert len(harness.publisher.published) == 1


async def test_releasing_hands_the_lease_back_only_when_held(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证仅在当前持有租约时才执行释放。

    Args: monkeypatch。
    """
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
    """验证预算充足时同一拍内发布全部就绪模型。

    Args: monkeypatch。
    """
    harness = build_harness(monkeypatch)
    wanted = (uuid.uuid4(), uuid.uuid4(), uuid.uuid4())
    harness.publisher.ready = wanted
    await harness.loop.tick()
    assert harness.publisher.published == list(wanted)


async def test_one_failing_model_does_not_stop_the_rest_of_the_tick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单个模型发布异常不阻断同拍其他模型继续发布。

    Args: monkeypatch。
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
    """验证预算耗尽后本拍立即停止而不超预算执行。

    Args: monkeypatch。
    """
    harness = build_harness(monkeypatch, budget_s=0.0)
    harness.publisher.ready = (uuid.uuid4(), uuid.uuid4())
    await harness.loop.tick()
    assert harness.publisher.published == []


async def test_a_slow_room_cannot_use_the_next_rooms_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证慢模型受整拍剩余预算限制且不挤占下一拍就绪模型。

    Args: monkeypatch。
    """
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
        """阻塞指定慢模型，其余模型转交默认发布假件。

        Args: database, reader, nodes, model_id, inference。
        """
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
    """验证发布间隔自每拍开始计起并扣除本拍执行耗时。

    Args: monkeypatch。
    """
    harness = build_harness(monkeypatch)
    clock = iter((0.0, 0.004))
    pauses: list[float] = []

    async def pause(delay_s: float) -> None:
        """记录休眠时长并停止循环。

        Args: delay_s。
        """
        pauses.append(delay_s)
        harness.loop.stop()

    monkeypatch.setattr(ac_publish_worker, "monotonic", lambda: next(clock))
    monkeypatch.setattr(harness.loop, "_pause", pause)
    await harness.loop.run()
    assert pauses == [pytest.approx(INTERVAL_S - 0.004)]


async def test_a_failing_tick_does_not_kill_the_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单拍异常不会导致发布循环提前终止。

    Args: monkeypatch。
    """
    harness = build_harness(monkeypatch)
    ticks = 0

    async def exploding() -> None:
        """记录调用次数并在第二次触发后停止循环且抛出异常。"""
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
    """验证写入失败时仅记录失败事件而不误记为哨兵值写入。

    Args: monkeypatch, caplog。
    """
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
    """验证未预期异常日志保留原始错误消息。

    Args: monkeypatch, caplog。
    """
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
