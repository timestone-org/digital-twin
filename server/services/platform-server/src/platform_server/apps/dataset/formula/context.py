"""将预取的历史记录与模型绑定转换为公式求值所需的外部上下文。"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, tzinfo
from decimal import Context, Decimal, DecimalException

from platform_server.apps.dataset.formula.analysis import (
    AnalysisModel,
    AnalysisUnavailable,
    ModelMemo,
)
from platform_server.apps.dataset.formula.complete_windows import (
    sum_complete_window,
)
from platform_server.apps.dataset.formula.errors import FormulaError
from platform_server.apps.dataset.formula.evaluator import ExternalKey
from platform_server.apps.dataset.formula.refs import FormulaDeps, WindowRef
from platform_server.apps.dataset.formula.snapshot import RowSnapshot
from platform_server.apps.dataset.formula.values import (
    finite,
    is_blank,
    to_number,
)
from platform_server.apps.dataset.formula.window_index import (
    WindowIndex,
    WindowSlice,
    ts_bounds,
)
from platform_server.apps.dataset.formula.windows import window_lower_bound

_AGGREGATE_PRECISION = 660  # 聚合计算精度
_AGGREGATE_CONTEXT = Context(
    prec=_AGGREGATE_PRECISION
)  # 整列聚合高精度计算上下文


def _as_decimal(value: Decimal | float) -> Decimal:
    """将聚合总和底数转为十进制数值。Args: value。"""
    return value if isinstance(value, Decimal) else Decimal(str(value))


def _extreme(
    left: float | None,
    right: float | None,
    pick: Callable[[float, float], float],
) -> float | None:
    """合并两组可能为空的极值。Args: left, right, pick。"""
    if left is None:
        return right
    return left if right is None else pick(left, right)


@dataclass(frozen=True)
class WholeStats:
    """记录单列的数值样本统计、极值、总和与非数值在场数。"""

    minimum: float | None = None
    maximum: float | None = None
    total: Decimal | float | None = None
    count: int = 0  # 有限数值样本数
    non_numeric_count: int = 0

    @property
    def present_count(self) -> int:
        """返回全部在场非空值的数量。"""
        return self.count + self.non_numeric_count

    def average(self) -> float | None:
        """返回有效数值样本的平均值，无有效样本时为空。"""
        if self.total is None or self.count <= 0:
            return None
        total = _as_decimal(self.total)
        if not total.is_finite():
            return None
        try:
            mean = _AGGREGATE_CONTEXT.divide(total, Decimal(self.count))
            value = float(mean)
        except (DecimalException, OverflowError):
            return None
        return finite(value)

    def merge(self, other: "WholeStats") -> "WholeStats":
        """合并两组整列统计底数。Args: other。"""
        total = self.total if other.total is None else other.total
        if self.total is not None and other.total is not None:
            total = _AGGREGATE_CONTEXT.add(
                _as_decimal(self.total), _as_decimal(other.total)
            )
        return WholeStats(
            minimum=_extreme(self.minimum, other.minimum, min),
            maximum=_extreme(self.maximum, other.maximum, max),
            total=total,
            count=self.count + other.count,
            non_numeric_count=self.non_numeric_count + other.non_numeric_count,
        )

    def fold(self, value: object, *, occurrences: int = 1) -> "WholeStats":
        """将一个值或重复出现次数并入统计底数。Args: value, occurrences。"""
        if is_blank(value) or (
            isinstance(value, float) and finite(value) is None
        ):
            return self
        try:
            number = to_number(value, where="整列聚合")
        except FormulaError:
            number = None
        if number is None:
            return replace(
                self, non_numeric_count=self.non_numeric_count + occurrences
            )
        subtotal = _AGGREGATE_CONTEXT.multiply(
            Decimal(str(number)), Decimal(occurrences)
        )
        return self.merge(WholeStats(number, number, subtotal, occurrences))


@dataclass
class HistoryCache:
    """保存公式求值所需的历史数据、统计底数与模型绑定。"""

    # 日历回推使用的业务时区
    tz: tzinfo
    # 当前行之前的历史行
    prev_rows: list[RowSnapshot] = field(default_factory=list[RowSnapshot])
    # 按窗口规范写法索引的历史行
    window_rows: dict[str, list[RowSnapshot]] = field(
        default_factory=dict[str, list[RowSnapshot]]
    )
    # 当前行在窗口快照中需排除的下标
    window_excluded: int | None = None
    # 按列键索引的整列聚合统计底数
    whole_stats: dict[str, WholeStats] = field(
        default_factory=dict[str, WholeStats]
    )
    # 按函数名与列键缓存的整列聚合求值结果
    whole_values: dict[tuple[str, str], tuple[WholeStats | None, object]] = (
        field(
            default_factory=dict[
                tuple[str, str], tuple[WholeStats | None, object]
            ]
        )
    )
    # 本批次共用的模型绑定或不可用标识
    models: dict[str, "AnalysisModel | AnalysisUnavailable"] = field(
        default_factory=dict[str, "AnalysisModel | AnalysisUnavailable"]
    )
    # 本批次共用的预测结果备忘
    model_memo: "ModelMemo | None" = None
    # 按外部表编码索引的历史行
    external_rows: dict[str, list[RowSnapshot]] = field(
        default_factory=dict[str, list[RowSnapshot]]
    )
    # 窗口聚合查询索引
    window_index: WindowIndex = field(default_factory=WindowIndex)


def empty_cache() -> HistoryCache:
    """返回不包含任何历史数据与模型绑定的空缓存。"""
    return HistoryCache(tz=UTC)


def build_externals(
    deps: FormulaDeps, cache: HistoryCache, current: RowSnapshot | None
) -> dict[ExternalKey, object]:
    """根据公式依赖与历史缓存构造外部值映射。Args: deps, cache, current。"""
    externals: dict[ExternalKey, object] = {}
    for model in deps.model:
        externals[("model", model.code)] = cache.models.get(
            model.code, AnalysisUnavailable(reason="模型未绑定")
        )
    for ref in deps.external:
        row = _as_of(cache.external_rows.get(ref.table_code) or [], current)
        externals[("ext", ref.table_code, ref.key)] = (
            None if row is None else row.get(ref.key)
        )
    for whole in deps.whole:
        stats = cache.whole_stats.get(whole.key)
        cache_key = (whole.func, whole.key)
        cached = cache.whole_values.get(cache_key)
        if cached is not None and cached[0] is stats:
            value = cached[1]
        else:
            value = _whole_value(whole.func, stats)
            cache.whole_values[cache_key] = (stats, value)
        externals[("all", whole.func, whole.key)] = value
    for prev in deps.prev:
        index = prev.steps - 1
        row = cache.prev_rows[index] if index < len(cache.prev_rows) else None
        externals[("prev", prev.key, prev.steps)] = (
            None if row is None else row.get(prev.key)
        )
    for window in deps.window:
        externals[("win", window.func, window.key, window.spec.literal)] = (
            _window_value(window, cache, current)
        )
    return externals


def _window_value(
    ref: WindowRef, cache: HistoryCache, current: RowSnapshot | None
) -> object:
    """计算单个时间窗引用的聚合结果。Args: ref, cache, current。"""
    if current is None:
        return None
    if ref.table_code is not None:
        rows = cache.external_rows.get(ref.table_code) or []
        return _window_aggregate(ref, cache, rows, current.ts, None)
    joins = (
        current.values.get(ref.key) is not None or ref.spec.step_s is not None
    )
    rows = cache.window_rows.get(ref.spec.literal, ())
    return _window_aggregate(
        ref, cache, rows, current.ts, current if joins else None
    )


def _window_aggregate(
    ref: WindowRef,
    cache: HistoryCache,
    rows: Sequence[RowSnapshot],
    ts: datetime,
    extra: RowSnapshot | None,
) -> object:
    """在指定时间范围内切分记录并按窗口函数口径聚合。

    Args: ref, cache, rows, ts, extra。
    """
    lower = window_lower_bound(ts, ref.spec, cache.tz)
    start, end = ts_bounds(rows, lower, ts, is_closed=ref.spec.is_today)
    excluded = cache.window_excluded if ref.table_code is None else None
    if ref.spec.step_s is not None:
        picked = [*rows[start:end]]
        if excluded is not None and start <= excluded < end:
            picked.pop(excluded - start)
        if extra is not None:
            picked.append(extra)
        return sum_complete_window(
            ((row.ts, row.get(ref.column_key)) for row in picked),
            lower,
            ts,
            ref.spec.step_s,
        )
    column = cache.window_index.column(rows, ref.column_key)
    return _aggregate(
        ref.func,
        WindowSlice(column, start, end, ref.column_key, extra, excluded),
    )


def _as_of(
    rows: list[RowSnapshot], current: RowSnapshot | None
) -> RowSnapshot | None:
    """返回时刻不晚于当前行的最后一条记录。Args: rows, current。"""
    if current is None:
        return None
    low, high = 0, len(rows)
    while low < high:
        middle = (low + high) // 2
        if rows[middle].ts <= current.ts:
            low = middle + 1
        else:
            high = middle
    return rows[low - 1] if low > 0 else None


# 时间窗数值序列聚合函数映射
_SERIES_REDUCERS: dict[str, Callable[[list[float]], float]] = {
    "SUM_OVER": sum,
    "AVG_OVER": lambda series: sum(series) / len(series),
    "MIN_OVER": min,
    "MAX_OVER": max,
}
# 整列聚合派生函数映射
_WHOLE_DERIVERS: dict[str, Callable[[WholeStats], float | None]] = {
    "MIN_ALL": lambda stats: stats.minimum,
    "MAX_ALL": lambda stats: stats.maximum,
    "SUM_ALL": lambda stats: (
        None if stats.total is None else float(stats.total)
    ),
    "AVG_ALL": WholeStats.average,
}


def _aggregate(func: str, window: WindowSlice) -> object:
    """按窗口函数名聚合窗口切片为标量结果。Args: func, window。"""
    if func == "COUNT_OVER":
        return float(window.count())
    if func == "FIRST_OVER":
        return window.first()
    if func == "LAST_OVER":
        return window.last()
    series = window.numbers()
    if func == "ALL_ZERO_OVER":
        return None if not series else all(value == 0 for value in series)
    reducer = _SERIES_REDUCERS.get(func)
    if reducer is None:  # pragma: no cover - 名单由契约测试锁死
        raise FormulaError(f"未实现的窗口函数 {func}")
    return finite(reducer(series)) if series else None


def _whole_value(func: str, stats: WholeStats | None) -> object:
    """由整列统计底数计算指定整列聚合函数的值。Args: func, stats。"""
    if stats is None:
        return None
    if func == "COUNT_ALL":
        return float(stats.present_count)
    if stats.count == 0:
        return None
    deriver = _WHOLE_DERIVERS.get(func)
    if deriver is None:  # pragma: no cover - 名单由契约测试锁死
        raise FormulaError(f"未实现的整列聚合函数 {func}")
    value = deriver(stats)
    return None if value is None else finite(value)
