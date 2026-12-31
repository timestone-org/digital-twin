"""提供台账公式列区间重算任务的执行与生命周期管理。"""

import asyncio
import contextlib
import uuid
from collections.abc import Coroutine
from dataclasses import asdict, dataclass, field
from datetime import datetime, tzinfo
from typing import Any

from lib.errors import AppError
from lib.logging import get_logger
from lib.utils.timeutils import format_rfc3339, utcnow
from platform_server.apps.dataset.crud import (
    RecordWindow,
    column_crud,
    record_crud,
    table_crud,
)
from platform_server.apps.dataset.crud.session_route import (
    record_session_of,
    record_store_of,
)
from platform_server.apps.dataset.errors import (
    DatasetBackfillInvalid,
    DatasetRecomputeLockLost,
)
from platform_server.apps.dataset.formula import FormulaError
from platform_server.apps.dataset.protocols import RecomputeStatus
from platform_server.apps.dataset.services.backfill_jobs import (
    LOCK_TTL_S,
    BackfillJobs,
)
from platform_server.apps.dataset.services.dirty import (
    DatasetDirtyLog,
    mark_dirty,
)
from platform_server.apps.dataset.services.record_compute import (
    MAX_RECOMPUTE_ROWS,
    RecomputeOutcome,
    build_scope,
    log_recompute,
    recompute_range,
)
from platform_server.apps.dataset.services.record_history import prepare_models
from platform_server.apps.dataset.services.sessions import Sessions

_logger = get_logger("platform.dataset.compute")

RECOMPUTE_STATE_PREFIX = "platform:dataset:recompute:"  # 任务状态键前缀
RECOMPUTE_BUDGET_S = 1800.0  # 单次重算总时长预算（秒）
RENEW_EVERY_S = LOCK_TTL_S / 3  # 执行权续期间隔（秒）

STATUS_RUNNING: RecomputeStatus = "running"  # 运行中状态
STATUS_DONE: RecomputeStatus = "done"  # 完成状态
STATUS_FAILED: RecomputeStatus = "failed"  # 失败状态

# 服务关停导致任务中断时的提示
_STOPPED_MESSAGE = "重算中断（服务正在关停），本次一行都没写入，重发即可"
_ERROR_LIMIT = 512  # 错误信息截断长度


@dataclass
class RecomputeJobState:
    """重算任务对外可见的状态记录。"""

    table_id: str
    table_code: str
    status: RecomputeStatus
    since: datetime | None
    until: datetime | None
    started_at: datetime
    updated_at: datetime
    recomputed: int = 0
    failed: int = 0
    is_truncated: bool = False
    limit: int = MAX_RECOMPUTE_ROWS
    finished_at: datetime | None = None
    error: str | None = None
    message: str = ""

    def to_payload(self) -> dict[str, Any]:
        """将任务状态转换为可序列化的字典。"""
        return {
            key: format_rfc3339(value) if isinstance(value, datetime) else value
            for key, value in asdict(self).items()
        }

    def fail(self, error: str, message: str) -> None:
        """将任务标记为失败态并记录错误与提示信息。

        Args: error, message。
        """
        self.status = STATUS_FAILED
        self.error = error[:_ERROR_LIMIT]
        self.message = message


@dataclass(frozen=True)
class RecomputeContext:
    """单次重算任务运行所需的协作者集合。"""

    sessions: Sessions
    dirty: DatasetDirtyLog
    jobs: BackfillJobs
    timezone: tzinfo
    token: str


@dataclass
class RecomputeRunner:
    """负责启动与管理后台重算任务生命周期的执行器。"""

    sessions: Sessions
    dirty: DatasetDirtyLog
    jobs: BackfillJobs
    timezone: tzinfo
    instance: str
    tasks: dict[uuid.UUID, asyncio.Task[None]] = field(
        default_factory=dict[uuid.UUID, "asyncio.Task[None]"]
    )

    def context(self, token: str) -> RecomputeContext:
        """构造单次重算任务的执行上下文。

        Args: token。
        """
        return RecomputeContext(
            sessions=self.sessions,
            dirty=self.dirty,
            jobs=self.jobs,
            timezone=self.timezone,
            token=token,
        )

    def launch(self, state: RecomputeJobState, *, token: str) -> None:
        """异步启动指定台账的后台重算任务。

        Args: state, token。
        """
        self._track(state, run_recompute(self.context(token), state))

    def _track(
        self, state: RecomputeJobState, work: Coroutine[Any, Any, None]
    ) -> None:
        """启动并跟踪后台重算任务。

        Args: state, work。
        """
        table_id = uuid.UUID(state.table_id)
        task = asyncio.create_task(
            work, name=f"dataset-recompute-{table_id.hex}"
        )
        self.tasks[table_id] = task
        task.add_done_callback(lambda _task: self.tasks.pop(table_id, None))

    async def drain(self, timeout_s: float) -> None:
        """等待运行中的重算任务收尾或超时取消。

        Args: timeout_s。
        """
        running = [task for task in self.tasks.values() if not task.done()]
        if not running:
            return
        _done, pending = await asyncio.wait(running, timeout=timeout_s)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.wait(pending)


async def run_recompute(
    context: RecomputeContext, state: RecomputeJobState
) -> None:
    """执行后台重算任务并完成终态记录与资源释放。

    Args: context, state。
    """
    try:
        async with asyncio.timeout(RECOMPUTE_BUDGET_S):
            outcome = await _guarded(context, state)
        _record_outcome(state, outcome)
        await _finalize(context, state)
    except asyncio.CancelledError:
        state.fail("进程关停", _STOPPED_MESSAGE)
        await _finalize(context, state)
        raise
    except Exception as error:
        _logger.error(
            "dataset_recompute_failed",
            "重算任务出错，本次没有写入任何一行",
            table_code=state.table_code,
            error_type=type(error).__name__,
        )
        state.fail(_error_text(error), f"重算失败：{_error_text(error)}")
        await _finalize(context, state)
    finally:
        await _release(context, uuid.UUID(state.table_id))


async def _guarded(
    context: RecomputeContext, state: RecomputeJobState
) -> RecomputeOutcome:
    """在持有有效执行权期间完成重算任务。

    Args: context, state。
    """
    table_id = uuid.UUID(state.table_id)
    keeper = asyncio.create_task(_keep_lock(context, table_id))
    work = asyncio.create_task(_recompute_once(context, state))
    try:
        await asyncio.wait({keeper, work}, return_when=asyncio.FIRST_COMPLETED)
        if work.done():
            return work.result()
        work.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await work
        keeper.result()
        raise DatasetRecomputeLockLost(
            "重算中止：这张台账的锁已经不在本次任务手上"
        )
    finally:
        for task in (keeper, work):
            task.cancel()
        await asyncio.gather(keeper, work, return_exceptions=True)


async def _keep_lock(context: RecomputeContext, table_id: uuid.UUID) -> None:
    """周期性维持指定台账的重算执行权。

    Args: context, table_id。
    """
    while True:
        await asyncio.sleep(RENEW_EVERY_S)
        if not await context.jobs.renew(table_id, context.token):
            raise DatasetRecomputeLockLost(
                "重算中止：这张台账的锁已经不在本次任务手上"
            )


async def _recompute_once(
    context: RecomputeContext, state: RecomputeJobState
) -> RecomputeOutcome:
    """执行指定台账与时间范围的一次完整重算。

    Args: context, state。
    """
    table_id = uuid.UUID(state.table_id)
    window = RecordWindow(
        table_id=table_id, since=state.since, until=state.until
    )
    async with context.sessions.session() as session:
        table = await table_crud.get(session, table_id)
        if table is None:
            raise DatasetBackfillInvalid("这张台账已被删除，重算中止")
        columns = await column_crud.list_by_table(session, table_id)
        scope = await build_scope(
            session, columns=columns, timezone=context.timezone
        )
        if scope.plan.is_empty:
            return RecomputeOutcome(0, 0, False, MAX_RECOMPUTE_ROWS)
        if scope.plan.model_refs and not await record_crud.has_rows_in(
            session, window
        ):
            return RecomputeOutcome(0, 0, False, MAX_RECOMPUTE_ROWS)
    scope = await prepare_models(context.sessions, scope)
    async with context.sessions.session() as session:
        table = await table_crud.get(session, table_id)
        if table is None:
            raise DatasetBackfillInvalid("这张台账已被删除，重算中止")
        outcome = await recompute_range(
            session, scope, table_id=table_id, window=window
        )
        if outcome.recomputed:
            if record_store_of(session) is None:
                await record_session_of(session).flush()
            mark_dirty(session, context.dirty, table.code)
    log_recompute(table_id, outcome)
    return outcome


def _record_outcome(
    state: RecomputeJobState, outcome: RecomputeOutcome
) -> None:
    """将重算结果写入任务状态。

    Args: state, outcome。
    """
    state.status = STATUS_DONE
    state.recomputed = outcome.recomputed
    state.failed = outcome.failed
    state.is_truncated = outcome.is_truncated
    state.limit = outcome.limit
    state.message = finish_message(state)


def finish_message(state: RecomputeJobState) -> str:
    """生成重算任务终态提示文本。

    Args: state。
    """
    text = f"已重算 {state.recomputed} 行"
    if state.failed:
        text += f"，其中 {state.failed} 行存在求值错误"
    if state.is_truncated:
        text += "；待重算的行数触顶，请缩小时间范围后再算一次"
    return text


async def _finalize(
    context: RecomputeContext, state: RecomputeJobState
) -> None:
    """记录任务完成时间并写入终态。

    Args: context, state。
    """
    now = utcnow()
    state.finished_at = now
    await context.jobs.write(state, at=now, is_quiet=True)


async def _release(context: RecomputeContext, table_id: uuid.UUID) -> None:
    """释放指定台账的重算执行权。

    Args: context, table_id。
    """
    try:
        await context.jobs.release(table_id, context.token)
    except Exception as error:
        _logger.warning(
            "dataset_recompute_release_failed",
            "重算锁没放掉，等它自己过期",
            table_id=str(table_id),
            error_type=type(error).__name__,
        )


def _error_text(error: Exception) -> str:
    """将异常转换为可对外展示的任务错误描述。

    Args: error。
    """
    if isinstance(error, AppError):
        return error.message
    if isinstance(error, FormulaError):
        return f"公式编译不过：{error}"
    if isinstance(error, TimeoutError):
        return f"超过 {RECOMPUTE_BUDGET_S:g} 秒的预算"
    return type(error).__name__
