"""报告待投递任务的补偿调度与状态维护。"""

import asyncio
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from pydantic import BaseModel, Field, ValidationError

from lib.logging import get_logger
from lib.stream import StreamLike
from lib.utils.timeutils import format_rfc3339
from platform_server.apps.dataset.services import Sessions
from platform_server.apps.report.crud import renders

STREAM = "platform:report:jobs"  # 报告任务队列流名称
GROUP = "report-workers"  # 报告任务消费组名称
PUBLISH_TIMEOUT_S = 5  # 单次队列发布超时秒数
DISPATCH_LEASE_S = 30  # 单条任务认领租期秒数
DISPATCH_TIMEOUT_S = 15  # 单条任务投递超时秒数
DISPATCH_COOLDOWN_S = 60  # 投递失败冷却秒数
MAX_DISPATCH_PER_TICK = 20  # 单轮调度最大处理任务数
MAX_TICK_S = 20  # 单轮调度总时限秒数
MAX_ATTEMPTS = 64  # 单条任务最大记录尝试次数
_logger = get_logger("platform.report.dispatch")


class _DispatchState(BaseModel):
    """任务投递状态元数据。"""

    attempts: int = Field(default=0, ge=0, le=MAX_ATTEMPTS)
    next_attempt_at: str = ""
    token: str = ""
    message_id: str | None = None


@dataclass(frozen=True)
class DispatchAttempt:
    """单次可执行投递的任务凭证。"""

    render_id: uuid.UUID
    token: str
    traceparent: str
    attempts: int
    deadline_s: float


def message_fields(render_id: uuid.UUID, traceparent: str) -> dict[str, str]:
    """构造任务队列消息字段。Args: render_id, traceparent。"""
    return {
        "envelope_version": "1",
        "render_id": str(render_id),
        "traceparent": traceparent,
        "idempotency_key": str(render_id),
    }


def initial_payload(now: datetime) -> dict[str, object]:
    """构造待投递任务的初始状态载荷。Args: now。"""
    state = _DispatchState(
        next_attempt_at=format_rfc3339(
            now + timedelta(seconds=DISPATCH_COOLDOWN_S)
        )
    )
    return {"_dispatch": state.model_dump(mode="json")}


def _prior_attempts(payload: dict[str, object] | None) -> int:
    """读取任务历史投递尝试次数。Args: payload。"""
    try:
        return _DispatchState.model_validate(
            (payload or {}).get("_dispatch", {})
        ).attempts
    except ValidationError:
        return 0


def _cooldown(attempts: int, is_delivered: bool) -> int:
    """计算下次投递冷却秒数。Args: attempts, is_delivered。"""
    if not is_delivered:
        return DISPATCH_COOLDOWN_S
    return min(3600, 300 * 2 ** min(attempts - 1, 4))


class ReportDispatcher:
    """报告任务队列补偿投递器。"""

    def __init__(self, database: Sessions, stream: StreamLike) -> None:
        """初始化数据库与队列依赖。Args: database, stream。"""
        self._database = database
        self._stream = stream
        self._stop = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._last_failed = False

    def stop(self) -> None:
        """标记停止接收新的投递任务。"""
        self._stop.set()

    async def drain(self, timeout_s: float) -> None:
        """在超时内等待进行中的投递完成。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "report_dispatch_drain_timeout", "报告投递未在关停宽限期内完成"
            )

    async def tick(self) -> int:
        """执行一轮待投递任务补偿处理。"""
        started = time.monotonic()
        self._idle.clear()
        delivered = 0
        try:
            async with asyncio.timeout_at(started + MAX_TICK_S):
                for _ in range(MAX_DISPATCH_PER_TICK):
                    if self._stop.is_set():
                        break
                    attempt = await self._take()
                    if attempt is None:
                        break
                    if await self._deliver(attempt):
                        delivered += 1
                    elif self._last_failed:
                        break
        except TimeoutError:
            _logger.warning(
                "report_dispatch_budget_exhausted",
                "报告投递批次超过时限，保留待投递任务",
            )
        finally:
            self._idle.set()
        return delivered

    async def _take(self) -> DispatchAttempt | None:
        """认领一条待投递任务并返回投递凭证。"""
        async with asyncio.timeout(PUBLISH_TIMEOUT_S):
            async with self._database.session() as session:
                lease_started = time.monotonic()
                now = await renders.dispatch_clock(session)
                pending = await renders.pending_dispatch(session, 1)
                if not pending:
                    return None
                row = pending[0]
                state = _DispatchState(
                    attempts=min(
                        _prior_attempts(row.result_json) + 1, MAX_ATTEMPTS
                    ),
                    token=uuid.uuid4().hex,
                    next_attempt_at=format_rfc3339(
                        now + timedelta(seconds=DISPATCH_LEASE_S)
                    ),
                )
                row.result_json = {"_dispatch": state.model_dump(mode="json")}
                row.updated_at = now
                attempt = DispatchAttempt(
                    row.id,
                    state.token,
                    row.traceparent,
                    state.attempts,
                    lease_started + DISPATCH_LEASE_S,
                )
        return attempt

    async def _deliver(self, attempt: DispatchAttempt) -> bool:
        """向队列发布单条任务并回写状态。Args: attempt。"""
        self._last_failed = False
        if time.monotonic() >= attempt.deadline_s:
            return False
        try:
            async with asyncio.timeout_at(
                min(attempt.deadline_s, time.monotonic() + DISPATCH_TIMEOUT_S)
            ):
                async with self._database.session() as session:
                    if not await renders.owns_dispatch(
                        session, attempt.render_id, attempt.token
                    ):
                        return False
                if time.monotonic() >= attempt.deadline_s:
                    return False
                async with asyncio.timeout(PUBLISH_TIMEOUT_S):
                    message_id = await self._stream.publish(
                        STREAM,
                        message_fields(attempt.render_id, attempt.traceparent),
                    )
                await self._save(attempt, message_id)
                return True
        except Exception as error:
            self._last_failed = True
            _logger.warning(
                "report_dispatch_failed",
                "报告投递暂未完成，等待补偿",
                render_id=str(attempt.render_id),
                error_type=type(error).__name__,
            )
            try:
                async with asyncio.timeout(PUBLISH_TIMEOUT_S):
                    await self._save(attempt, None)
            except Exception as save_error:
                _logger.warning(
                    "report_dispatch_save_failed",
                    "报告投递冷却回写失败，留待租约过期后重试",
                    render_id=str(attempt.render_id),
                    error_type=type(save_error).__name__,
                )
            return False

    async def _save(
        self, attempt: DispatchAttempt, message_id: str | None
    ) -> None:
        """持久化单条任务的投递结果与下次时间。Args: attempt, message_id。"""
        async with self._database.session() as session:
            now = await renders.dispatch_clock(session)
            state = _DispatchState(
                attempts=attempt.attempts,
                message_id=message_id,
                next_attempt_at=format_rfc3339(
                    now
                    + timedelta(
                        seconds=_cooldown(
                            attempt.attempts, message_id is not None
                        )
                    )
                ),
            )
            await renders.save_dispatch(
                session,
                attempt.render_id,
                attempt.token,
                {"_dispatch": state.model_dump(mode="json")},
            )
