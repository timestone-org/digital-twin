"""提供台账公式列的求值计划编译、单行计算与区间重算能力。"""

import asyncio
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, tzinfo
from itertools import chain, groupby
from time import monotonic
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from platform_server.apps.dataset.crud import (
    RecordWindow,
    record_crud,
    table_crud,
)
from platform_server.apps.dataset.formula import (
    AnalysisModel,
    AnalysisUnavailable,
    AsyncBatchAnalysisModel,
    BatchAnalysisModel,
    ColumnFormula,
    EvalContext,
    FormulaError,
    HistoryCache,
    ModelMemo,
    PredictKey,
    RowSnapshot,
    WholeStats,
    WindowIndex,
    build_externals,
    build_plan,
    evaluate,
)
from platform_server.apps.dataset.models import DatasetColumn, DatasetRecord
from platform_server.apps.dataset.services.effective import (
    effective_values,
    to_snapshot,
)
from platform_server.apps.dataset.services.formula_library import library_for
from platform_server.apps.dataset.services.record_history import (
    ComputeScope,
    RowSpan,
    RowTarget,
    earliest_window_lower_bound,
    fold_current,
    load_external_rows,
    load_formula_rows,
    load_history,
    load_whole_stats,
)

_logger = get_logger("platform.dataset.compute")

FORMULA_SOURCE = "formula"  # 公式计算列来源标识
MAX_RECOMPUTE_ROWS = 200_000  # 单次重算最大行数上限
YIELD_EVERY = 50  # 批量求值协作让出步长
YIELD_BUDGET_S = 0.02  # 连续求值时间片预算（秒）


@dataclass(frozen=True)
class RecomputeOutcome:
    """区间重算的执行统计结果。"""

    recomputed: int
    failed: int
    is_truncated: bool
    limit: int


def has_formula_columns(columns: Sequence[DatasetColumn]) -> bool:
    """判断列定义中是否包含配置了公式的计算列。

    Args: columns。
    """
    return any(
        column.source == FORMULA_SOURCE and bool(column.formula)
        for column in columns
    )


async def build_scope(
    session: AsyncSession,
    *,
    columns: Sequence[DatasetColumn],
    timezone: tzinfo,
) -> ComputeScope:
    """为指定列定义编译公式求值作用域。

    Args: session, columns, timezone。
    """
    known_keys = {column.key for column in columns}
    entries = [
        ColumnFormula(key=column.key, name=column.name, formula=column.formula)
        for column in columns
        if column.source == FORMULA_SOURCE and column.formula
    ]
    if not entries:
        return ComputeScope(
            plan=build_plan((), known_keys),
            table_ids={},
            timezone=timezone,
        )
    table_ids = await table_crud.code_to_id(session)
    plan = build_plan(
        sorted(entries, key=lambda item: item.key),
        known_keys,
        known_tables=frozenset(table_ids),
        library=await library_for(session, columns),
    )
    return ComputeScope(
        plan=plan,
        table_ids=table_ids,
        timezone=timezone,
    )


def evaluate_row(
    scope: ComputeScope,
    ts: datetime,
    values: dict[str, Any],
    cache: HistoryCache,
) -> tuple[dict[str, Any], dict[str, str]]:
    """计算单行的全部公式列值及单列求值错误。

    Args: scope, ts, values（生效值）, cache。
    """
    computed: dict[str, Any] = {}
    errors: dict[str, str] = dict(scope.plan.failures)
    for key in scope.plan.order:
        merged = {**values, **computed}
        current = RowSnapshot(ts=ts, values=merged)
        parsed = scope.plan.parsed[key]
        try:
            externals = build_externals(parsed.deps, cache, current)
            computed[key] = evaluate(
                parsed,
                EvalContext(
                    values=merged,
                    externals=externals,
                    row_ts=ts,
                    model_memo=cache.model_memo,
                ),
            )
        except FormulaError as error:
            computed[key] = None
            errors[key] = str(error)
    return computed, errors


async def compute_row(
    session: AsyncSession, scope: ComputeScope, target: RowTarget
) -> tuple[dict[str, Any], dict[str, str]]:
    """读取上下文并计算指定数据行的公式列结果。

    Args: session, scope, target。
    """
    if scope.plan.is_empty:
        return {}, {}
    values = target.current_values or {}
    passes = _pass_limit(scope)
    if passes <= 1:
        cache = await load_history(session, scope, target)
        await _collect_row_predictions(scope, target.ts, values, cache)
        return evaluate_row(scope, target.ts, values, cache)
    cache = await load_history(
        session, scope, replace(target, current_values=None)
    )
    base = dict(cache.whole_stats)
    computed: dict[str, Any] = {}
    errors: dict[str, str] = {}
    for _ in range(passes):
        cache.whole_stats = fold_current(base, {**values, **computed})
        await _collect_row_predictions(scope, target.ts, values, cache)
        following, following_errors = evaluate_row(
            scope, target.ts, values, cache
        )
        is_converged = following == computed and following_errors == errors
        computed, errors = following, following_errors
        if is_converged:
            break
    return computed, errors


async def recompute_range(
    session: AsyncSession,
    scope: ComputeScope,
    *,
    table_id: uuid.UUID,
    window: RecordWindow,
) -> RecomputeOutcome:
    """重算指定时间窗口内数据行的公式列并统计结果。

    Args: session, scope, table_id, window。
    """
    if scope.plan.is_empty:
        return RecomputeOutcome(0, 0, False, MAX_RECOMPUTE_ROWS)
    fetched = await record_crud.scan_oldest(
        session, window=window, limit=MAX_RECOMPUTE_ROWS
    )
    is_truncated = len(fetched) > MAX_RECOMPUTE_ROWS
    targets = fetched[:MAX_RECOMPUTE_ROWS]
    if not targets:
        return RecomputeOutcome(0, 0, is_truncated, MAX_RECOMPUTE_ROWS)
    peers = (
        await _peers_after_cap(session, table_id, targets)
        if is_truncated
        and scope.local_windows
        and fetched[MAX_RECOMPUTE_ROWS].ts == targets[-1].ts
        else []
    )
    failed = await _run_passes(session, scope, table_id, targets, peers)
    return RecomputeOutcome(
        recomputed=len(targets),
        failed=failed,
        is_truncated=is_truncated,
        limit=MAX_RECOMPUTE_ROWS,
    )


async def _peers_after_cap(
    session: AsyncSession, table_id: uuid.UUID, targets: list[DatasetRecord]
) -> list[DatasetRecord]:
    """查询截断边界同刻未包含在目标批次中的其余行。

    Args: session, table_id, targets。
    """
    moment = targets[-1].ts
    included = {record.row_id for record in targets if record.ts == moment}
    rows = await load_formula_rows(
        session, RecordWindow(table_id=table_id, since=moment, until=moment)
    )
    return [row for row in rows if row.row_id not in included]


def _same_time_snapshots(
    targets: list[DatasetRecord], trailing: list[DatasetRecord]
) -> dict[datetime, list[RowSnapshot]]:
    """构建同刻分组的行快照映射。

    Args: targets, trailing。
    """
    peers: dict[datetime, list[RowSnapshot]] = {}
    for moment, records in groupby(
        chain(targets, trailing), key=lambda record: record.ts
    ):
        group = list(records)
        if len(group) > 1:
            peers[moment] = [to_snapshot(record) for record in group]
    return peers


async def _run_passes(
    session: AsyncSession,
    scope: ComputeScope,
    table_id: uuid.UUID,
    targets: list[DatasetRecord],
    trailing: list[DatasetRecord],
) -> int:
    """迭代执行公式重算直至收敛，返回存在求值错误的行数。

    Args: session, scope, table_id, targets, trailing。
    """
    span = RowSpan(
        table_id=table_id,
        start=targets[0].ts,
        end=targets[-1].ts,
        timestamps=tuple(record.ts for record in targets),
    )
    batch = _Batch(
        values=[effective_values(record) for record in targets],
        seeds=await _seed_rows(session, scope, table_id, span),
        peers=(
            _same_time_snapshots(targets, trailing)
            if scope.local_windows
            else {}
        ),
        externals=await load_external_rows(session, scope, span),
        models=scope.models,
    )
    persisted = [
        (record.computed_json, record.compute_error) for record in targets
    ]
    has_async = _has_async_models(batch.models)
    await _collect_predictions(session, scope, targets, batch)
    failed = 0
    pass_limit = _pass_limit(scope)
    for step in range(pass_limit):
        if step > 0 and has_async:
            await _collect_predictions(session, scope, targets, batch)
        failed, has_changed = await _one_pass(session, scope, targets, batch)
        if not has_changed:
            break
        if step + 1 < pass_limit:
            await _save_dirty(session, targets, persisted)
    await _save_dirty(session, targets, persisted)
    return failed


async def _save_dirty(
    session: AsyncSession,
    targets: list[DatasetRecord],
    persisted: list[tuple[dict[str, Any] | None, dict[str, str] | None]],
) -> None:
    """持久化自上次刷写以来计算结果或错误状态发生变化的记录。

    Args: session, targets, persisted。
    """
    dirty_targets: list[DatasetRecord] = []
    for index, record in enumerate(targets):
        current = (record.computed_json, record.compute_error)
        if current != persisted[index]:
            dirty_targets.append(record)
            persisted[index] = current
    if dirty_targets:
        await record_crud.save_many(session, dirty_targets)


def _has_async_models(
    models: dict[str, AnalysisModel | AnalysisUnavailable],
) -> bool:
    """判断模型集合中是否包含异步批处理模型。

    Args: models。
    """
    return any(
        isinstance(model, AsyncBatchAnalysisModel) for model in models.values()
    )


async def _collect_row_predictions(
    scope: ComputeScope,
    ts: datetime,
    values: dict[str, Any],
    cache: HistoryCache,
) -> None:
    """为单行求值预收集并执行异步模型预测。

    Args: scope, ts, values, cache。
    """
    if not _has_async_models(scope.models):
        return
    memo = cache.model_memo or ModelMemo()
    cache.model_memo = memo
    for _ in range(max(1, len(scope.plan.order))):
        memo.is_collecting = True
        memo.requests = []
        evaluate_row(scope, ts, values, cache)
        if not memo.requests:
            break
        await _answer_async(memo, scope.models)
    memo.is_collecting = False


async def _collect_predictions(
    session: AsyncSession,
    scope: ComputeScope,
    targets: list[DatasetRecord],
    batch: "_Batch",
) -> None:
    """预收集批次内的模型预测请求并统一求值。

    Args: session, scope, targets, batch。
    """
    batched = [
        model
        for model in batch.models.values()
        if isinstance(model, (BatchAnalysisModel, AsyncBatchAnalysisModel))
        and model.should_batch
    ]
    if not batched:
        return
    memo = batch.memo or ModelMemo()
    batch.memo = memo
    rounds = (
        max(1, len(scope.plan.order)) if _has_async_models(batch.models) else 1
    )
    for _ in range(rounds):
        memo.is_collecting = True
        memo.requests = []
        await _one_pass(session, scope, targets, batch)
        if not memo.requests:
            break
        await _answer_async(memo, batch.models)
    memo.is_collecting = False


async def _answer_async(
    memo: ModelMemo, models: dict[str, AnalysisModel | AnalysisUnavailable]
) -> None:
    """按模型分组完成预收集预测请求的求值。

    Args: memo, models。
    """
    by_code: dict[str, list[PredictKey]] = {}
    for key in memo.requests:
        by_code.setdefault(key[0], []).append(key)
    memo.requests = []
    for code, keys in by_code.items():
        model = models.get(code)
        if isinstance(model, AsyncBatchAnalysisModel):
            await _answer_async_group(memo, model, keys)
        elif isinstance(model, BatchAnalysisModel):
            _answer_sync_group(memo, model, keys)


async def _answer_async_group(
    memo: ModelMemo,
    model: AsyncBatchAnalysisModel,
    keys: list[PredictKey],
) -> None:
    """执行单个异步模型的批量预测并记录结果或错误。

    Args: memo, model, keys。
    """
    try:
        answers = await model.predict_many_async(
            [(list(key[1]), key[2]) for key in keys]
        )
    except FormulaError:
        await _answer_individually_async(memo, model, keys)
        return
    for key, answer in zip(keys, answers, strict=True):
        memo.values[key] = answer


async def _answer_individually_async(
    memo: ModelMemo,
    model: AsyncBatchAnalysisModel,
    keys: list[PredictKey],
) -> None:
    """逐条执行异步模型预测并分别记录结果或错误。

    Args: memo, model, keys。
    """
    for key in keys:
        try:
            memo.values[key] = await model.predict_async(list(key[1]), key[2])
        except FormulaError as error:
            memo.errors[key] = str(error)


def _answer_sync_group(
    memo: ModelMemo,
    model: BatchAnalysisModel,
    keys: list[PredictKey],
) -> None:
    """执行单个同步模型的批量预测并写入结果缓存。

    Args: memo, model, keys。
    """
    try:
        answers = model.predict_many([(list(key[1]), key[2]) for key in keys])
    except FormulaError:
        if isinstance(model, AnalysisModel):
            _answer_individually(memo, model, keys)
        return
    for key, answer in zip(keys, answers, strict=True):
        memo.values[key] = answer


def _answer_individually(
    memo: ModelMemo, model: AnalysisModel, keys: list[PredictKey]
) -> None:
    """逐条执行同步模型预测以隔离出错请求。

    Args: memo, model, keys。
    """
    for key in keys:
        try:
            memo.values[key] = model.predict(list(key[1]), key[2])
        except FormulaError:
            continue


@dataclass
class _Batch:
    """单趟批次重算共享的输入数据集合。"""

    values: list[dict[str, Any]]
    seeds: list[RowSnapshot]
    peers: dict[datetime, list[RowSnapshot]]
    externals: dict[str, list[RowSnapshot]]
    models: dict[str, AnalysisModel | AnalysisUnavailable]
    memo: ModelMemo | None = None
    yield_deadline_s: float = 0.0


async def _one_pass(
    session: AsyncSession,
    scope: ComputeScope,
    targets: list[DatasetRecord],
    batch: _Batch,
) -> tuple[int, bool]:
    """对全部目标行执行一趟求值，返回错误行数及是否存在结果变化。

    Args: session, scope, targets, batch。
    """
    whole = await load_whole_stats(
        session,
        scope,
        RowTarget(table_id=targets[0].table_id, ts=targets[0].ts),
    )
    whole_values: dict[tuple[str, str], tuple[WholeStats | None, object]] = {}
    series = list(batch.seeds)
    index = WindowIndex()
    failed = 0
    has_changed = False
    batch.yield_deadline_s = monotonic() + YIELD_BUDGET_S
    for moment, records in groupby(enumerate(targets), key=_record_time):
        cache = _cache_of(scope, series, whole, whole_values, batch, index)
        peers = batch.peers.get(moment)
        before = len(series)
        if peers is not None:
            series.extend(peers)
        rows, errors, changed = await _evaluate_group(
            scope,
            batch,
            records,
            cache,
            before if peers is not None else None,
        )
        if peers is not None:
            del series[before:]
            index.rewind(series, before)
        series.extend(rows)
        failed += errors
        has_changed = has_changed or changed
    return failed, has_changed


def _record_time(positioned: tuple[int, DatasetRecord]) -> datetime:
    """提取带索引记录项的时间戳。

    Args: positioned。
    """
    return positioned[1].ts


async def _evaluate_group(
    scope: ComputeScope,
    batch: _Batch,
    records: Iterable[tuple[int, DatasetRecord]],
    cache: HistoryCache,
    first_peer: int | None,
) -> tuple[list[RowSnapshot], int, bool]:
    """求值同一时间戳的一组记录并汇总快照与状态变化。

    Args: scope, batch, records, cache, first_peer。
    """
    is_collecting = batch.memo is not None and batch.memo.is_collecting
    rows: list[RowSnapshot] = []
    failed = 0
    has_changed = False
    for offset, (position, record) in enumerate(records):
        cache.window_excluded = (
            None if first_peer is None else first_peer + offset
        )
        values = batch.values[position]
        computed, errors = evaluate_row(scope, record.ts, values, cache)
        if not is_collecting:
            has_changed = has_changed or computed != (
                record.computed_json or {}
            )
            record.computed_json = computed
            record.compute_error = errors or None
            failed += 1 if errors else 0
        rows.append(RowSnapshot(ts=record.ts, values={**values, **computed}))
        if (
            position + 1
        ) % YIELD_EVERY == 0 or monotonic() >= batch.yield_deadline_s:
            await asyncio.sleep(0)
            batch.yield_deadline_s = monotonic() + YIELD_BUDGET_S
    return rows, failed, has_changed


def _cache_of(
    scope: ComputeScope,
    series: list[RowSnapshot],
    whole: dict[str, WholeStats],
    whole_values: dict[tuple[str, str], tuple[WholeStats | None, object]],
    batch: "_Batch",
    index: WindowIndex,
) -> HistoryCache:
    """为下一行求值组装历史上下文缓存。

    Args: scope, series, whole, whole_values, batch, index。
    """
    externals = batch.externals
    models = batch.models
    cache = HistoryCache(tz=scope.timezone)
    if scope.max_prev > 0:
        cache.prev_rows = list(reversed(series[-scope.max_prev :]))
    cache.window_rows = {spec.literal: series for spec in scope.local_windows}
    cache.whole_stats = whole
    cache.whole_values = whole_values
    cache.external_rows = externals
    cache.models = models
    cache.model_memo = batch.memo
    cache.window_index = index
    return cache


async def _seed_rows(
    session: AsyncSession,
    scope: ComputeScope,
    table_id: uuid.UUID,
    span: RowSpan,
) -> list[RowSnapshot]:
    """加载目标区间之前所需的历史前置快照。

    Args: session, scope, table_id, span。
    """
    rows: list[DatasetRecord] = []
    before = (
        earliest_window_lower_bound(
            span.timestamps,
            scope.local_windows,
            scope.timezone,
            fallback=span.start,
        )
        if scope.local_windows
        else span.start
    )
    if scope.local_windows:
        rows = await load_formula_rows(
            session,
            window=RecordWindow(
                table_id=table_id, since=before, before=span.start
            ),
        )
    missing = scope.max_prev - len(rows)
    rows.reverse()
    if missing > 0:
        rows.extend(
            await record_crud.list_before(
                session,
                window=RecordWindow(table_id=table_id, before=before),
                limit=missing,
            )
        )
    return await _seed_snapshots(rows)


async def _seed_snapshots(
    newest_first: list[DatasetRecord],
) -> list[RowSnapshot]:
    """将历史记录转换为时间升序的快照列表。

    Args: newest_first。
    """
    snapshots: list[RowSnapshot] = []
    deadline_s = monotonic() + YIELD_BUDGET_S
    while newest_first:
        snapshots.append(to_snapshot(newest_first.pop()))
        if monotonic() >= deadline_s:
            await asyncio.sleep(0)
            deadline_s = monotonic() + YIELD_BUDGET_S
    return snapshots


def _pass_limit(scope: ComputeScope) -> int:
    """计算公式列整列聚合依赖收敛所需的最大迭代趟数。

    Args: scope。
    """
    whole_targets = {
        ref.key
        for ref in scope.plan.whole_refs
        if ref.table_code is None and ref.key in scope.plan.parsed
    }
    return 1 + len(whole_targets)


def log_recompute(table_id: uuid.UUID, outcome: RecomputeOutcome) -> None:
    """记录一次台账重算的统计日志。

    Args: table_id, outcome。
    """
    _logger.info(
        "dataset_records_recomputed",
        "台账公式列已重算",
        table_id=str(table_id),
        recomputed=outcome.recomputed,
        failed=outcome.failed,
        is_truncated=outcome.is_truncated,
    )
