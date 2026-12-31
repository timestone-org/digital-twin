"""执行历史回填任务的分批写入、收尾重算与终态更新。"""

import asyncio
import uuid
from dataclasses import dataclass
from zoneinfo import ZoneInfo

from lib.errors import AppError
from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.apps.dataset.crud import (
    RecordWindow,
    column_crud,
    record_crud,
    table_crud,
)
from platform_server.apps.dataset.errors import DatasetBackfillInvalid
from platform_server.apps.dataset.formula import FormulaError
from platform_server.apps.dataset.models import DatasetColumn
from platform_server.apps.dataset.services.aggregate import (
    HistoryReader,
    PointColumn,
    aggregate_cells,
)
from platform_server.apps.dataset.services.backfill_jobs import (
    LOCK_TTL_S,
    STATUS_CANCELLED,
    STATUS_DONE,
    STATUS_FAILED,
    BackfillJobs,
    BackfillJobState,
)
from platform_server.apps.dataset.services.backfill_plan import (
    BackfillBatch,
    BackfillPlan,
    batch_window,
    slice_batches,
)
from platform_server.apps.dataset.services.collect_run import (
    collected_rows,
    manual_defaults,
    manual_keys,
    point_columns,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.record_compute import (
    RecomputeOutcome,
    build_scope,
    recompute_range,
)
from platform_server.apps.dataset.services.record_history import (
    ComputeScope,
    prepare_models,
)
from platform_server.apps.dataset.services.sessions import Sessions
from platform_server.apps.dataset.services.table_service import require_table

_logger = get_logger("platform.dataset.backfill")

# 进程关停中断提示文案
_STOPPED_MESSAGE = "回填中断（服务正在关停）；已写入的部分有效，重发即可续跑"
RECOMPUTE_TIMEOUT_S = LOCK_TTL_S * 0.8  # 收尾重算超时秒数


@dataclass(frozen=True)
class BackfillContext:
    """封装单次回填任务所需的协作依赖与预算配置。"""

    sessions: Sessions
    history: HistoryReader
    dirty: DatasetDirtyLog
    jobs: BackfillJobs
    token: str
    # 单批处理超时秒数
    batch_timeout_s: float
    # 进程关停通知事件
    stopped: asyncio.Event


@dataclass(frozen=True)
class _Scope:
    """表示回填目标表的列定义与点位汇总列集合。"""

    table_id: uuid.UUID
    columns: list[DatasetColumn]
    points: list[PointColumn]


async def run_backfill(
    context: BackfillContext, plan: BackfillPlan, state: BackfillJobState
) -> None:
    """运行后台回填任务并负责异常兜底与锁释放。

    Args: context, plan, state。
    """
    try:
        await _run(context, plan, state)
    except asyncio.CancelledError:
        state.fail("进程关停", _STOPPED_MESSAGE)
        await _finalize(context, state)
        raise
    except Exception as error:
        _logger.error(
            "dataset_backfill_failed",
            "回填任务出错，已写入的部分仍然有效",
            table_code=state.table_code,
            error_type=type(error).__name__,
        )
        state.fail(_error_text(error), f"回填失败：{_error_text(error)}")
        await _finalize(context, state)
    finally:
        await _release(context, uuid.UUID(state.table_id))


async def _run(
    context: BackfillContext, plan: BackfillPlan, state: BackfillJobState
) -> None:
    """串联目标加载、批次写入、收尾重算与终态落盘。

    Args: context, plan, state。
    """
    scope = await _load_scope(context, uuid.UUID(state.table_id))
    if scope is None:
        raise DatasetBackfillInvalid("这张台账已被删除，回填中止")
    if not scope.points:
        state.status = STATUS_DONE
        state.message = "这张台账没有绑定点位的汇总列，没有可回填的内容"
        await _finalize(context, state)
        return
    await _fill_batches(context, plan, state, scope)
    await _recompute_tail(context, plan, state, scope.columns)
    if state.status != STATUS_FAILED:
        state.message = finish_message(state)
    await _finalize(context, state)
    _logger.info(
        "dataset_backfill_finished",
        "回填收摊",
        table_code=state.table_code,
        status=state.status,
        buckets=state.done_buckets,
        rows=state.written_rows,
        recomputed=state.recomputed,
    )


async def _fill_batches(
    context: BackfillContext,
    plan: BackfillPlan,
    state: BackfillJobState,
    scope: _Scope,
) -> None:
    """按批次推进历史数据回填并响应关停或取消信号。

    Args: context, plan, state, scope。
    """
    table_id = uuid.UUID(state.table_id)
    for batch in slice_batches(plan):
        if context.stopped.is_set():
            state.fail("进程关停", _STOPPED_MESSAGE)
            return
        if await context.jobs.is_cancelled(table_id):
            state.status = STATUS_CANCELLED
            return
        rows = await _write_batch(context, plan, batch, scope)
        _advance(state, batch, rows)
        if rows:
            await context.dirty.mark(state.table_code)
        await context.jobs.write(state, at=utcnow(), is_quiet=True)
        if not await context.jobs.renew(table_id, context.token):
            state.fail(
                "单飞锁已失去", "回填中止：这张台账的回填锁已经不在本次任务手上"
            )
            return
        await asyncio.sleep(0)
    state.status = STATUS_DONE


async def _write_batch(
    context: BackfillContext,
    plan: BackfillPlan,
    batch: BackfillBatch,
    scope: _Scope,
) -> int:
    """聚合单批历史数据并写入台账记录表。

    Args: context, plan, batch, scope。
    """
    async with asyncio.timeout(context.batch_timeout_s):
        cells = await aggregate_cells(
            context.history,
            columns=scope.points,
            window=batch_window(plan, batch),
        )
        rows = collected_rows(
            scope.table_id, cells, manual_defaults(scope.columns)
        )
        if not rows:
            return 0
        async with context.sessions.session() as session:
            await require_table(session, scope.table_id, lock="reference")
            await record_crud.upsert_collected(
                session,
                table_id=scope.table_id,
                rows=rows,
                manual_keys=manual_keys(scope.columns),
            )
    return len(rows)


async def _recompute_tail(
    context: BackfillContext,
    plan: BackfillPlan,
    state: BackfillJobState,
    columns: list[DatasetColumn],
) -> None:
    """重算回填起点至当前的公式列并更新任务状态。

    Args: context, plan, state, columns。
    """
    if not state.written_rows or state.status == STATUS_FAILED:
        return
    table_id = uuid.UUID(state.table_id)
    if not await context.jobs.renew(table_id, context.token):
        state.fail(
            "单飞锁已失去", "回填中止：这张台账的回填锁已经不在本次任务手上"
        )
        return
    try:
        async with asyncio.timeout(RECOMPUTE_TIMEOUT_S):
            outcome = await _recompute_window(context, plan, state, columns)
    except TimeoutError:
        state.is_recompute_truncated = True
        state.notes.append(
            f"收尾重算超过 {RECOMPUTE_TIMEOUT_S:g} 秒被中止，**重算没做完**，"
            "请对回填区间之后再手动重算一次"
        )
        return
    if outcome is None:
        return
    _record_recompute(state, outcome.recomputed, outcome.failed)
    state.is_recompute_truncated = outcome.is_truncated
    if outcome.is_truncated:
        state.notes.append(
            f"待重算的行数触顶（{outcome.limit} 行），**重算没做完**，"
            "请对剩下的区间再手动重算一次"
        )
    if outcome.recomputed:
        await context.dirty.mark(state.table_code)


async def _recompute_window(
    context: BackfillContext,
    plan: BackfillPlan,
    state: BackfillJobState,
    columns: list[DatasetColumn],
) -> RecomputeOutcome | None:
    """对受回填影响的记录窗口执行公式重算。

    Args: context, plan, state, columns。
    """
    table_id = uuid.UUID(state.table_id)
    scope = await _compile(context.sessions, columns, plan.timezone, state)
    if scope is None:
        return None
    target = (
        RecordWindow(table_id=table_id)
        if scope.plan.needs_whole
        else RecordWindow(table_id=table_id, since=plan.first, until=utcnow())
    )
    async with context.sessions.session() as session:
        return await recompute_range(
            session,
            scope,
            table_id=table_id,
            window=target,
        )


def finish_message(state: BackfillJobState) -> str:
    """生成回填任务结束后的摘要文案。

    Args: state。
    """
    head = {
        STATUS_DONE: "回填完成",
        STATUS_CANCELLED: "回填已取消",
    }.get(state.status, "回填结束")
    parts = [
        f"{head}：{state.done_buckets}/{state.total_buckets} 个桶，"
        f"写入 {state.written_rows} 行"
    ]
    if state.recomputed:
        parts.append(f"重算 {state.recomputed} 行")
    if state.is_recompute_truncated:
        parts.append("重算没做完，请手动重算剩余区间")
    if state.is_clamped:
        parts.append("请求的区间被调整过，详见说明")
    return "；".join(parts)


async def _load_scope(
    context: BackfillContext, table_id: uuid.UUID
) -> _Scope | None:
    """加载目标台账的列定义与可聚合点位列。

    Args: context, table_id。
    """
    async with context.sessions.session() as session:
        table = await table_crud.get(session, table_id)
        if table is None:
            return None
        columns = await column_crud.list_by_table(session, table.id)
        return _Scope(
            table_id=table.id,
            columns=columns,
            points=point_columns(table, columns),
        )


async def _compile(
    sessions: Sessions,
    columns: list[DatasetColumn],
    timezone: str,
    state: BackfillJobState,
) -> ComputeScope | None:
    """构建公式重算上下文并在不可用时记录说明。

    Args: sessions, columns, timezone, state。
    """
    try:
        async with sessions.session() as read:
            scope = await build_scope(
                read, columns=columns, timezone=ZoneInfo(timezone)
            )
    except FormulaError as error:
        state.notes.append(f"公式编译不过，本次没有重算：{error}")
        return None
    return (
        None if scope.plan.is_empty else await prepare_models(sessions, scope)
    )


def _advance(state: BackfillJobState, batch: BackfillBatch, rows: int) -> None:
    """累加单批回填进度并刷新状态消息。

    Args: state, batch, rows。
    """
    state.done_buckets += batch.count
    state.written_rows += rows
    state.cursor = batch.last
    state.message = (
        f"回填中：{state.done_buckets}/{state.total_buckets} 个桶，"
        f"已写 {state.written_rows} 行"
    )


def _record_recompute(
    state: BackfillJobState, recomputed: int, failed: int
) -> None:
    """记录收尾重算统计并在存在失败行时追加说明。

    Args: state, recomputed, failed。
    """
    state.recomputed = recomputed
    state.recompute_failed = failed
    if failed:
        state.notes.append(
            f"重算时有 {failed} 行求值出错，那几格的公式值是空的，请检查公式"
        )


async def _finalize(context: BackfillContext, state: BackfillJobState) -> None:
    """记录完成时间并写入任务终态。

    Args: context, state。
    """
    now = utcnow()
    state.finished_at = now
    await context.jobs.write(state, at=now, is_quiet=True)


async def _release(context: BackfillContext, table_id: uuid.UUID) -> None:
    """释放回填任务占用的单飞锁并记录异常。

    Args: context, table_id。
    """
    try:
        await context.jobs.release(table_id, context.token)
    except Exception as error:
        _logger.warning(
            "dataset_backfill_release_failed",
            "回填锁没放掉，等它自己过期",
            table_id=str(table_id),
            error_type=type(error).__name__,
        )


def _error_text(error: Exception) -> str:
    """提取可对外展示的错误摘要文本。

    Args: error。
    """
    if isinstance(error, AppError):
        return error.message
    if isinstance(error, TimeoutError):
        return "这一批超出了预算"
    return type(error).__name__
