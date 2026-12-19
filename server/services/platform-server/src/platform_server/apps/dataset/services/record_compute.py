"""公式列的求值：编计划、算一行、按区间重算。

⚠ 长循环必须主动让出事件循环：几万行连算会把同进程的 `/health`、其余 API 与
WS 心跳一起阻塞几十秒。⚠ 不用 `asyncio.to_thread`——线程里改 ORM 实例会碰
SQLAlchemy 的线程安全边界。
"""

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

# 一次重算最多改写多少行。触顶时如实上报，不静默截断
MAX_RECOMPUTE_ROWS = 200_000
# 便宜行的数量上限与宽窗口的连续求值时间预算
YIELD_EVERY = 50
YIELD_BUDGET_S = 0.02


@dataclass(frozen=True)
class RecomputeOutcome:
    """一次区间重算的结果。"""

    recomputed: int
    failed: int
    is_truncated: bool
    limit: int


async def build_scope(
    session: AsyncSession,
    *,
    columns: Sequence[DatasetColumn],
    timezone: tzinfo,
) -> ComputeScope:
    """编一份求值计划。

    ⚠ 编不过的**单列**不让整表编译失败：它们各记一条原因落到那一格的
    `compute_error` 上（`ComputePlan.failures`）。真正会抛的只有环。
    Args: session, columns, timezone。
    """
    known_keys = {column.key for column in columns}
    entries = [
        ColumnFormula(key=column.key, name=column.name, formula=column.formula)
        for column in columns
        if column.source == "formula" and column.formula
    ]
    plan = build_plan(
        sorted(entries, key=lambda item: item.key),
        known_keys,
        known_tables=await table_crud.all_codes(session),
        library=await library_for(session, columns),
    )
    return ComputeScope(
        plan=plan,
        table_ids=await table_crud.code_to_id(session),
        timezone=timezone,
    )


def evaluate_row(
    scope: ComputeScope,
    ts: datetime,
    values: dict[str, Any],
    cache: HistoryCache,
) -> tuple[dict[str, Any], dict[str, str]]:
    """按拓扑序算完一行的全部公式列（纯同步）。

    ⚠ 某一列求值抛错只记进 `errors` 并把那一格置空，别的列照常出数：一条写坏
    的公式不该让整行——乃至整批重算——失败。
    Args: scope, ts, values（须是 effective 值）, cache。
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
    """算一行：取历史 → 求值。

    Args: session, scope, target（`current_values` 须是 effective 值——与历史
        邻居走同一套取值口径，否则同一列会在「本行」与「PREV 里的本行」取到
        两个不同的数）。
    """
    if scope.plan.is_empty:
        return {}, {}
    values = target.current_values or {}
    passes = _pass_limit(scope)
    if passes <= 1:
        cache = await load_history(session, scope, target)
        await _collect_row_predictions(scope, target.ts, values, cache)
        return evaluate_row(scope, target.ts, values, cache)
    # 要迭代时先拿**未折算**的库内底数，折算改由下面每趟自己做，否则本行的值
    # 会被折进去两次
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
    """重算区间内每一行的公式列，只写 `computed_json` 与 `compute_error`。

    ⚠ 触顶判定多查一行，不拿 `len(rows) == limit` 猜：恰好只有上限那么多行时
    数据其实是完整的，猜法会把它误报成截断（§6.2）。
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
    """补齐边界同刻组中本次不重写的行。Args: session, table_id, targets。"""
    moment = targets[-1].ts
    included = {record.row_id for record in targets if record.ts == moment}
    rows = await load_formula_rows(
        session, RecordWindow(table_id=table_id, since=moment, until=moment)
    )
    return [row for row in rows if row.row_id not in included]


def _same_time_snapshots(
    targets: list[DatasetRecord], trailing: list[DatasetRecord]
) -> dict[datetime, list[RowSnapshot]]:
    """冻结批次起点的同刻行与公式缓存。Args: targets, trailing。"""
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
    """跑到收敛为止，返回出现求值错误的行数。

    Args: session, scope, table_id, targets（按 ts 升序）, trailing。
    """
    span = RowSpan(
        table_id=table_id,
        start=targets[0].ts,
        end=targets[-1].ts,
        timestamps=tuple(record.ts for record in targets),
    )
    batch = _Batch(
        # 重算只写计算值，故 effective 值在整趟里不变，整批取一次
        values=[effective_values(record) for record in targets],
        seeds=await _seed_rows(session, scope, table_id, span),
        peers=(
            _same_time_snapshots(targets, trailing)
            if scope.local_windows
            else {}
        ),
        externals=await load_external_rows(session, scope, span),
        # ⚠ 模型定义整批装一次：漏了这一处的症状是「单行试算对、全表重算全空」
        models=scope.models,
    )
    has_async = _has_async_models(batch.models)
    await _collect_predictions(session, scope, targets, batch)
    failed = 0
    for step in range(_pass_limit(scope)):
        if step > 0 and has_async:
            await _collect_predictions(session, scope, targets, batch)
        failed, has_changed = await _one_pass(session, scope, targets, batch)
        if not has_changed:
            break
    return failed


def _has_async_models(
    models: dict[str, AnalysisModel | AnalysisUnavailable],
) -> bool:
    return any(
        isinstance(model, AsyncBatchAnalysisModel) for model in models.values()
    )


async def _collect_row_predictions(
    scope: ComputeScope,
    ts: datetime,
    values: dict[str, Any],
    cache: HistoryCache,
) -> None:
    """单行写路径下为异步二进制模型预收集并批量求值，不阻塞事件循环。"""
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
    """批量相位：先空跑一遍收齐全部 `PREDICT` 调用，一次算完存进备忘。

    ⚠ 只在**真划算**时跑：树模型那一类逐行调等于逐行付一次到 C 的往返，几万行
    要几十秒；纯 JSON 那些一行就是几个乘加，为它多走一趟收集反而是净亏。
    ⚠ 收集这一趟**不写记录**：它算出来的那些 None 是占位，落库就成了「重算一次
    先把整列清空」。
    ⚠ 收不齐不影响正确性：真实相位里命不中备忘的照样逐行现算（D11b）。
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
    """按模型分组求值；通道 B 异步模型在独立工作进程执行，不占事件循环。"""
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
    for key in keys:
        try:
            memo.values[key] = await model.predict_async(list(key[1]), key[2])
        except FormulaError as error:
            memo.errors[key] = str(error)


def _answer(
    memo: ModelMemo, models: dict[str, AnalysisModel | AnalysisUnavailable]
) -> None:
    """把收集到的调用按模型分组，一个模型一次算完。

    ⚠ 分组的键是**公式标识**：两条绑定可以指着同一个模型版本，但它们的实参
    映射未必一样，混在一起算就是把甲的实参喂给乙。
    Args: memo, models。
    """
    by_code: dict[str, list[PredictKey]] = {}
    for key in memo.requests:
        by_code.setdefault(key[0], []).append(key)
    memo.requests = []
    for code, keys in by_code.items():
        model = models.get(code)
        if isinstance(model, BatchAnalysisModel):
            _answer_sync_group(memo, model, keys)


def _answer_sync_group(
    memo: ModelMemo,
    model: BatchAnalysisModel,
    keys: list[PredictKey],
) -> None:
    try:
        answers = model.predict_many([(list(key[1]), key[2]) for key in keys])
    except FormulaError:
        # ⚠ 单行求值出错（如 log 遇负数或实参不合法）时不得拖垮整批：
        # 退回逐行填充正常行，坏行留给正式相位记入各自 compute_error
        if isinstance(model, AnalysisModel):
            _answer_individually(memo, model, keys)
        return
    for key, answer in zip(keys, answers, strict=True):
        memo.values[key] = answer


def _answer_individually(
    memo: ModelMemo, model: AnalysisModel, keys: list[PredictKey]
) -> None:
    """批量调用抛 FormulaError 时的逐行隔离回退。Args: memo, model, keys。"""
    for key in keys:
        try:
            memo.values[key] = model.predict(list(key[1]), key[2])
        except FormulaError:
            continue


@dataclass
class _Batch:
    """一趟重算里对每一行都相同的那几份输入。"""

    values: list[dict[str, Any]]
    seeds: list[RowSnapshot]
    peers: dict[datetime, list[RowSnapshot]]
    externals: dict[str, list[RowSnapshot]]
    #: 这一批共用的模型定义。⚠ 整批装一次：漏了这一处的症状是「单行试算对、
    #: 全表重算全空」（docs/MODELING_DESIGN.md §7.2）
    models: dict[str, AnalysisModel | AnalysisUnavailable]
    #: 这一批共用的 `PREDICT` 备忘；没开批量相位时是 `None`
    memo: ModelMemo | None = None
    yield_deadline_s: float = 0.0


async def _one_pass(
    session: AsyncSession,
    scope: ComputeScope,
    targets: list[DatasetRecord],
    batch: _Batch,
) -> tuple[int, bool]:
    """跑一遍全部目标行，返回 (出错行数, 有没有值变过)。

    Args: session, scope, targets, batch。
    """
    whole = await load_whole_stats(
        session,
        scope,
        RowTarget(table_id=targets[0].table_id, ts=targets[0].ts),
    )
    series = list(batch.seeds)
    # 一趟一份：这一趟的历史串只追加，窗口索引因此能逐行追平而不必重建
    index = WindowIndex()
    failed = 0
    has_changed = False
    batch.yield_deadline_s = monotonic() + YIELD_BUDGET_S
    for moment, records in groupby(enumerate(targets), key=_record_time):
        cache = _cache_of(scope, series, whole, batch, index)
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
    return positioned[1].ts


async def _evaluate_group(
    scope: ComputeScope,
    batch: _Batch,
    records: Iterable[tuple[int, DatasetRecord]],
    cache: HistoryCache,
    first_peer: int | None,
) -> tuple[list[RowSnapshot], int, bool]:
    """同刻共用前值和同伴快照。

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
    batch: "_Batch",
    index: WindowIndex,
) -> HistoryCache:
    """从内存里那串已算过的行切出下一行要用的历史。

    ⚠ 窗口不在这里精确切：求值层会按各自的下界再切一次，多给几行不会算错，
    而少给一行会静默少算（`formula.context._window_value`）。
    Args: scope, series, whole, batch, index（整趟共用的窗口索引）。
    """
    externals = batch.externals
    models = batch.models
    cache = HistoryCache(tz=scope.timezone)
    if scope.max_prev > 0:
        cache.prev_rows = list(reversed(series[-scope.max_prev :]))
    cache.window_rows = {spec.literal: series for spec in scope.local_windows}
    cache.whole_stats = whole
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
    """区间之前的种子行：够 `PREV` 回溯、也够最宽的窗口覆盖。

    ⚠ 少了它，区间里最早那几行的 `PREV` 与时间窗会算成空——而它们在库里明明
    有上文，只是这一趟没取进来。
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
    """按升序转换并逐行释放历史 ORM 对象。Args: newest_first。"""
    snapshots: list[RowSnapshot] = []
    deadline_s = monotonic() + YIELD_BUDGET_S
    while newest_first:
        snapshots.append(to_snapshot(newest_first.pop()))
        if monotonic() >= deadline_s:
            await asyncio.sleep(0)
            deadline_s = monotonic() + YIELD_BUDGET_S
    return snapshots


def _pass_limit(scope: ComputeScope) -> int:
    """本表公式列 `*_ALL` 依赖链收敛所需的最大趟数。

    ⚠ 每趟至少稳定一层被 `*_ALL` 引用的公式列，上限随不同公式目标数线性增长，
    既保证深链收敛，又防止跨行 `PREV` 反馈造成死循环。
    Args: scope。
    """
    whole_targets = {
        ref.key
        for ref in scope.plan.whole_refs
        if ref.table_code is None and ref.key in scope.plan.parsed
    }
    return 1 + len(whole_targets)


def log_recompute(table_id: uuid.UUID, outcome: RecomputeOutcome) -> None:
    """把一次重算的规模记下来。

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
