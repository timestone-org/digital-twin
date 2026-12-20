"""报告待投递记录的读取兼容、超时与有界恢复。"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.report.test_api_worker import Sessions

from lib.auth import CallerContext
from lib.db import run_after_commit_hooks
from lib.errors import DependencyUnavailable
from platform_server.apps.report.models import ReportRender
from platform_server.apps.report.services import dispatch, render_service
from platform_server.apps.report.services.dispatch import ReportDispatcher
from platform_server.apps.report.services.worker import (
    ReportWorker,
    WorkerOptions,
)

# 测试追踪标识
TRACE = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01"


def pending_row():
    """构造待投递状态的渲染记录样本。"""
    return ReportRender(
        id=uuid.uuid4(),
        template_id=None,
        schedule_id=None,
        period="2026-10",
        granularity="month",
        timezone="UTC",
        kind="render",
        status="pending",
        warnings_json=[],
        error=None,
        created_at=datetime.now(UTC),
        started_at=None,
        finished_at=None,
        created_by="author",
        traceparent=TRACE,
        snapshot_json={},
        result_json={"_dispatch": {"attempts": 1}},
    )


async def test_pending_dispatch_metadata_is_not_parsed_as_a_preview(
    monkeypatch,
):
    """验证待投递记录中的内部元数据不会被解析为预览结果。

    Args: monkeypatch。
    """
    row = pending_row()
    monkeypatch.setattr(
        render_service, "require_render", AsyncMock(return_value=row)
    )
    caller = CallerContext(
        uuid.uuid4(), "reader", "admin", frozenset({"report:render"})
    )
    async with AsyncSession() as session:
        result = await render_service.read_render(session, row.id, caller)
    assert result.status == "pending"
    assert result.preview is None


async def test_initial_publish_has_a_hard_timeout(monkeypatch):
    """验证首次发布任务受硬超时约束避免无限阻塞。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        render_service, "PUBLISH_TIMEOUT_S", 0.01, raising=False
    )

    async def blocked(*_arguments):
        """模拟持续阻塞的发布调用。

        Args: _arguments。
        """
        await asyncio.Event().wait()

    stream = SimpleNamespace(publish=AsyncMock(side_effect=blocked))
    async with AsyncSession() as session:
        render_service.enqueue(session, pending_row(), stream)
        await asyncio.wait_for(run_after_commit_hooks(session), timeout=0.2)
    stream.publish.assert_awaited_once()


def dispatcher_fakes(monkeypatch, *, publish=None):
    """组装调度器及其替代依赖夹具。

    Args: monkeypatch, publish。
    """
    row = pending_row()
    pending = AsyncMock(side_effect=[[row], []])
    monkeypatch.setattr(
        dispatch.renders,
        "dispatch_clock",
        AsyncMock(side_effect=lambda *_arguments: datetime.now(UTC)),
    )
    monkeypatch.setattr(dispatch.renders, "pending_dispatch", pending)
    monkeypatch.setattr(
        dispatch.renders, "owns_dispatch", AsyncMock(return_value=True)
    )
    saved = AsyncMock(return_value=True)
    monkeypatch.setattr(dispatch.renders, "save_dispatch", saved)
    stream = SimpleNamespace(publish=publish or AsyncMock(return_value="1-0"))
    return ReportDispatcher(Sessions(), stream), row, stream, pending, saved


async def test_recovery_publishes_outside_transactions_and_keeps_original_trace(
    monkeypatch,
):
    """验证补偿恢复在事务外投递并保留原始链路追踪标识。

    Args: monkeypatch。
    """
    consumer, row, stream, _pending, saved = dispatcher_fakes(monkeypatch)
    now = datetime.now(UTC)
    assert await consumer.tick() == 1
    fields = stream.publish.await_args.args[1]
    assert fields["render_id"] == str(row.id)
    assert fields["traceparent"] == TRACE
    assert saved.await_args.args[2] == row.result_json["_dispatch"]["token"]
    state = saved.await_args.args[3]["_dispatch"]
    assert state["token"] == ""
    assert state["message_id"] == "1-0"
    assert datetime.fromisoformat(
        state["next_attempt_at"].replace("Z", "+00:00")
    ) >= now + timedelta(seconds=299)


async def test_failed_dispatch_has_cooldown_without_immediate_retry(
    monkeypatch,
):
    """验证投递失败后进入冷却时间而不立即重试。

    Args: monkeypatch。
    """
    consumer, _row, stream, pending, saved = dispatcher_fakes(
        monkeypatch,
        publish=AsyncMock(side_effect=DependencyUnavailable("Redis不可用")),
    )
    now = datetime.now(UTC)
    assert await consumer.tick() == 0
    stream.publish.assert_awaited_once()
    pending.assert_awaited_once()
    state = saved.await_args.args[3]["_dispatch"]
    assert state["message_id"] is None
    assert datetime.fromisoformat(
        state["next_attempt_at"].replace("Z", "+00:00")
    ) >= now + timedelta(seconds=59)


async def test_expired_or_superseded_dispatch_token_cannot_publish(monkeypatch):
    """验证令牌过期或被接管时禁止执行投递。

    Args: monkeypatch。
    """
    consumer, _row, stream, _pending, saved = dispatcher_fakes(monkeypatch)
    monkeypatch.setattr(
        dispatch.renders, "owns_dispatch", AsyncMock(return_value=False)
    )
    assert await consumer.tick() == 0
    stream.publish.assert_not_awaited()
    saved.assert_not_awaited()


async def test_dispatch_stop_does_not_claim_more_work(monkeypatch):
    """验证调度器停止后不再认领新的待投递任务。

    Args: monkeypatch。
    """
    consumer, _row, stream, pending, _saved = dispatcher_fakes(monkeypatch)

    async def publish(*_arguments):
        """触发调度器停止并返回模拟消息标识。

        Args: _arguments。
        """
        consumer.stop()
        return "1-0"

    stream.publish.side_effect = publish
    assert await consumer.tick() == 1
    await consumer.drain(0.1)
    pending.assert_awaited_once()


async def test_dispatch_tick_is_bounded_to_single_row_claims(monkeypatch):
    """验证单次调度轮询遵守认领上限并逐条认领任务。

    Args: monkeypatch。
    """
    consumer, _row, stream, pending, _saved = dispatcher_fakes(monkeypatch)
    pending.side_effect = lambda *_arguments: [pending_row()]
    assert await consumer.tick() == dispatch.MAX_DISPATCH_PER_TICK
    assert stream.publish.await_count == dispatch.MAX_DISPATCH_PER_TICK
    assert all(call.args[1] == 1 for call in pending.await_args_list)


async def test_worker_recovers_when_group_creation_initially_fails(monkeypatch):
    """验证消费者在首次建组失败后能够自动重试恢复。

    Args: monkeypatch。
    """
    stream = SimpleNamespace(ensure_group=AsyncMock())
    consumer = ReportWorker(
        WorkerOptions(
            database=Sessions(),
            stream=stream,
            store=SimpleNamespace(),
            consumer="test",
        ),
        SimpleNamespace(),
    )
    attempts = 0

    async def ensure(_target):
        """模拟首次建组失败并唤醒后续重试。

        Args: _target。
        """
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            consumer._wake.set()
            raise DependencyUnavailable("Redis不可用")

    async def tick(_target):
        """在恢复后停止消费者循环。

        Args: _target。
        """
        consumer.stop()

    stream.ensure_group.side_effect = ensure
    monkeypatch.setattr(consumer, "_tick", tick)
    await asyncio.wait_for(consumer.run(), timeout=0.2)
    assert attempts == 2


@pytest.fixture
def expire_tick_budget(monkeypatch):
    """提供主动耗尽单轮调度超时预算的测试夹具。

    Args: monkeypatch。
    """
    create_timeout = asyncio.timeout_at
    tick_budget: asyncio.Timeout | None = None

    def capture(deadline_s: float | None) -> asyncio.Timeout:
        """捕获并保存当前调度预算超时对象。

        Args: deadline_s。
        """
        nonlocal tick_budget
        assert deadline_s is not None
        tick_budget = create_timeout(deadline_s)
        return tick_budget

    async def expire(*_arguments: object) -> None:
        """立即触发超时预算到期并保持等待。

        Args: _arguments。
        """
        assert tick_budget is not None
        tick_budget.reschedule(asyncio.get_running_loop().time())
        await asyncio.Event().wait()

    monkeypatch.setattr(dispatch.asyncio, "timeout_at", capture)
    return expire


async def test_tick_budget_cancels_a_slow_claim(
    monkeypatch, expire_tick_budget
):
    """验证调度预算到期会取消慢认领操作且不执行发布。

    Args: monkeypatch, expire_tick_budget。
    """
    consumer, _row, stream, _pending, _saved = dispatcher_fakes(monkeypatch)
    blocked = AsyncMock(side_effect=expire_tick_budget)
    monkeypatch.setattr(consumer, "_take", blocked)

    assert await asyncio.wait_for(consumer.tick(), timeout=5) == 0
    blocked.assert_awaited_once()
    stream.publish.assert_not_awaited()


async def test_tick_budget_cancels_slow_delivery_and_keeps_lease(
    monkeypatch, expire_tick_budget
):
    """验证调度预算到期会取消慢投递并保留租约令牌。

    Args: monkeypatch, expire_tick_budget。
    """
    consumer, row, _stream, _pending, saved = dispatcher_fakes(monkeypatch)
    blocked = AsyncMock(side_effect=expire_tick_budget)
    monkeypatch.setattr(consumer, "_deliver", blocked)

    assert await asyncio.wait_for(consumer.tick(), timeout=5) == 0
    blocked.assert_awaited_once()
    assert row.result_json["_dispatch"]["token"]
    saved.assert_not_awaited()


async def test_pause_after_claim_cannot_publish_with_elapsed_lease(monkeypatch):
    """验证认领后租约已过期时禁止继续发布或回写状态。

    Args: monkeypatch。
    """
    consumer, _row, stream, _pending, saved = dispatcher_fakes(monkeypatch)
    monkeypatch.setattr(dispatch, "DISPATCH_LEASE_S", 0.01)
    attempt = await consumer._take()
    assert attempt is not None
    await asyncio.sleep(0.02)
    assert not await consumer._deliver(attempt)
    stream.publish.assert_not_awaited()
    saved.assert_not_awaited()


@pytest.mark.parametrize("phase", ["group", "read"])
async def test_unknown_queue_error_exits_instead_of_polling(monkeypatch, phase):
    """验证未知队列异常会立即退出而非持续轮询。

    Args: monkeypatch, phase。
    """
    stream = SimpleNamespace(ensure_group=AsyncMock())
    consumer = ReportWorker(
        WorkerOptions(
            database=Sessions(),
            stream=stream,
            store=SimpleNamespace(),
            consumer="test",
        ),
        SimpleNamespace(),
    )
    unexpected = RuntimeError("unexpected queue implementation error")
    if phase == "group":
        stream.ensure_group.side_effect = unexpected
    tick = AsyncMock(side_effect=unexpected)
    monkeypatch.setattr(consumer, "_tick", tick)
    with pytest.raises(
        RuntimeError, match="unexpected queue implementation error"
    ):
        async with asyncio.timeout(0.2):
            await consumer.run()
    stream.ensure_group.assert_awaited_once()
    assert tick.await_count == (1 if phase == "read" else 0)
