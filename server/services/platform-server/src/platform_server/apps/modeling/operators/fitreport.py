"""缺失值填充与离群裁剪的结果报告块构建能力。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from platform_server.apps.modeling.operators.frame import Frame, numbers_of
from platform_server.apps.modeling.operators.reporting import (
    MAX_BIN_COLUMNS,
    MAX_CELL_COLUMNS,
    NOTE_ALERT,
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    CellChange,
    ColumnBins,
    Item,
    ReportBlock,
    annotated,
    bins_block,
    cells_block,
    fits_block,
)
from platform_server.apps.modeling.operators.steps import (
    column_bins,
    ratio_of,
    samples_of,
    spread_of,
)

PORT = "frame"  # 报告挂载的输出端口
NO_FILL_REASON = "训练行上这一列全是空值，按配置没有填"  # 未填充列原因
NO_BOUND_REASON = "训练行上这一列的取值太少，定不出上下界"  # 未定界列原因
NOTHING_FITTED = (  # 全列跳过告警文案
    "所有列都被跳过，这一步没有任何作用，也因此发布不了——"
    "请去掉这一步，或改选列与跳过策略"
)


@dataclass(frozen=True)
class ColumnFit:
    """记录单列拟合样本数与统计摘要。"""

    rows: int
    stats: Mapping[str, float] | None = None


@dataclass(frozen=True)
class Bound:
    """表示数值列的上下界范围。"""

    low: float
    high: float


@dataclass(frozen=True)
class FillRun:
    """记录单次缺失值填充的输入与拟合结果。"""

    source: Frame
    keys: tuple[str, ...]
    fills: Mapping[str, float]
    fit: Mapping[str, ColumnFit]
    train_rows: int
    strategy: str


@dataclass(frozen=True)
class ClipRun:
    """记录单次离群裁剪的输入与定界结果。"""

    source: Frame
    train: Frame
    keys: tuple[str, ...]
    bounds: Mapping[str, Bound]
    fit: Mapping[str, ColumnFit]
    method: str
    threshold: float
    is_split: bool


def fill_blocks(run: FillRun) -> tuple[ReportBlock, ...]:
    """构建缺失值填充报告块集合。Args: run。"""
    cells = _fill_cells(run)
    if not run.fills:
        cells = annotated(cells, NOTE_ALERT, (NOTHING_FITTED,))
    return (cells, _fill_fits(run), _fill_bins(run))


def clip_blocks(run: ClipRun) -> tuple[ReportBlock, ...]:
    """构建离群裁剪报告块集合。Args: run。"""
    touched = {key: _touch_of(run, key) for key in run.keys}
    cells = _clip_cells(run, touched)
    if not run.bounds:
        cells = annotated(cells, NOTE_ALERT, (NOTHING_FITTED,))
    return (
        cells,
        _clip_fits(run, touched),
        _clip_bins(run, touched),
    )


@dataclass(frozen=True)
class _Touch:
    """记录单列裁剪触界计数与被裁剪样例。"""

    low: int
    high: int
    untouched: int
    samples: Sequence[float | str | None]

    @property
    def changed(self) -> int:
        """返回上下界合计被裁剪的单元格数。"""
        return self.low + self.high


def _fill_cells(run: FillRun) -> ReportBlock:
    """构建缺失值填充数量统计块。Args: run。"""
    counted = [
        (key, _null_count(run.source, key))
        for key in run.keys
        if key in run.fills
    ]
    filled = [pair for pair in counted if pair[1] > 0]
    filled.sort(key=lambda pair: (-pair[1], pair[0]))
    return cells_block(
        BlockAt(
            zone="step", title="缺失值填充统计", port=PORT, tier=TIER_SCALAR
        ),
        [
            CellChange(key=key, changed=count)
            for key, count in filled[:MAX_CELL_COLUMNS]
        ],
    )


def _fill_fits(run: FillRun) -> ReportBlock:
    """构建逐列填充参数表报告块。Args: run。"""
    return fits_block(
        BlockAt(zone="table", title="逐列填充", port=PORT, tier=TIER_SMALL),
        method=run.strategy,
        train_rows=run.train_rows,
        total_rows=run.source.row_count,
        by_column=[_fill_row(run, key) for key in run.keys],
    )


def _fill_row(run: FillRun, key: str) -> Item:
    """构建单列填充表条目。Args: run, key。"""
    fill = run.fills.get(key)
    nulls = _null_count(run.source, key)
    fit = run.fit.get(key)
    return {
        "key": key,
        "params": {
            "fill": fill,
            "filled": nulls if fill is not None else 0,
            "null_ratio_before": ratio_of(nulls, run.source.row_count),
            "fit_rows": None if fit is None else fit.rows,
        },
        "skipped_reason": "" if fill is not None else NO_FILL_REASON,
    }


def _fill_bins(run: FillRun) -> ReportBlock:
    """构建填充前数值分布直方图报告块。Args: run。"""
    keys = [key for key in run.keys if key in run.fills]
    ranked = sorted(keys, key=lambda key: (-_null_count(run.source, key), key))
    return bins_block(
        BlockAt(
            zone="charts",
            title="填充前分布",
            port=PORT,
            tier=TIER_LARGE,
            is_primary=True,
        ),
        [_fill_column(run, key) for key in ranked[:MAX_BIN_COLUMNS]],
    )


def _fill_column(run: FillRun, key: str) -> ColumnBins:
    """构建单列填充前分布与填充值参考线。Args: run, key。"""
    mark: Item = {
        "at": run.fills[key],
        "label": "填充值",
        "intent": "warning",
    }
    return column_bins(
        key, spread_of(numbers_of(run.source, key)), marks=(mark,)
    )


def _clip_cells(run: ClipRun, touched: Mapping[str, _Touch]) -> ReportBlock:
    """构建离群值裁剪数量统计块。Args: run, touched。"""
    changed = [key for key in run.keys if touched[key].changed > 0]
    changed.sort(key=lambda key: (-touched[key].changed, key))
    return cells_block(
        BlockAt(
            zone="step", title="离群值裁剪统计", port=PORT, tier=TIER_SCALAR
        ),
        [
            _clip_cell(run, key, touched[key])
            for key in changed[:MAX_CELL_COLUMNS]
        ],
    )


def _clip_cell(run: ClipRun, key: str, touch: _Touch) -> CellChange:
    """构建单列裁剪变更统计条目。Args: run, key, touch。"""
    bound = run.bounds.get(key)
    return CellChange(
        key=key,
        changed=touch.changed,
        low=None if bound is None else bound.low,
        high=None if bound is None else bound.high,
        samples=touch.samples,
    )


def _clip_fits(run: ClipRun, touched: Mapping[str, _Touch]) -> ReportBlock:
    """构建逐列定界参数表报告块。Args: run, touched。"""
    return fits_block(
        BlockAt(zone="table", title="逐列定界", port=PORT, tier=TIER_SMALL),
        method=run.method,
        train_rows=run.train.row_count,
        total_rows=run.source.row_count,
        by_column=[_clip_row(run, key, touched[key]) for key in run.keys],
    )


def _clip_row(run: ClipRun, key: str, touch: _Touch) -> Item:
    """构建单列定界表条目。Args: run, key, touch。"""
    bound = run.bounds.get(key)
    fit = run.fit.get(key)
    stats: Mapping[str, float] = (
        {} if fit is None or fit.stats is None else fit.stats
    )
    return {
        "key": key,
        "params": {
            "k": run.threshold,
            "mean": stats.get("mean"),
            "sd": stats.get("sd"),
            "q1": stats.get("q1"),
            "q3": stats.get("q3"),
            "low": None if bound is None else bound.low,
            "high": None if bound is None else bound.high,
            "clipped_low": touch.low,
            "clipped_high": touch.high,
            "untouched": touch.untouched,
            "fit_rows": None if fit is None else fit.rows,
            **_reach(run, key),
        },
        "skipped_reason": "" if bound is not None else NO_BOUND_REASON,
    }


def _reach(run: ClipRun, key: str) -> dict[str, Any]:
    """计算训练段与全量数据的取值范围及越界标记。Args: run, key。"""
    train = _extent(run.train, key)
    whole = _extent(run.source, key)
    beyond = None
    if run.is_split and train is not None and whole is not None:
        beyond = whole[0] < train[0] or whole[1] > train[1]
    return {
        "train_low": None if train is None else train[0],
        "train_high": None if train is None else train[1],
        "all_low": None if whole is None else whole[0],
        "all_high": None if whole is None else whole[1],
        "beyond_train": beyond,
    }


def _clip_bins(run: ClipRun, touched: Mapping[str, _Touch]) -> ReportBlock:
    """构建裁剪前数值分布直方图报告块。Args: run, touched。"""
    keys = [key for key in run.keys if key in run.bounds]
    keys.sort(key=lambda key: (-touched[key].changed, key))
    return bins_block(
        BlockAt(
            zone="charts",
            title="裁剪前分布",
            port=PORT,
            tier=TIER_LARGE,
            is_primary=True,
        ),
        [_clip_column(run, key) for key in keys[:MAX_BIN_COLUMNS]],
    )


def _clip_column(run: ClipRun, key: str) -> ColumnBins:
    """构建单列裁剪前分布与上下界参考线。Args: run, key。"""
    bound = run.bounds[key]
    marks: tuple[Item, ...] = (
        {"at": bound.low, "label": "下界", "intent": "danger"},
        {"at": bound.high, "label": "上界", "intent": "danger"},
    )
    return column_bins(key, spread_of(numbers_of(run.source, key)), marks=marks)


def _touch_of(run: ClipRun, key: str) -> _Touch:
    """统计指定列触及上下界及未变更的单元格数。Args: run, key。"""
    bound = run.bounds.get(key)
    values = [
        value for value in numbers_of(run.source, key) if value is not None
    ]
    if bound is None:
        return _Touch(0, 0, len(values), ())
    low = sum(1 for value in values if value < bound.low)
    high = sum(1 for value in values if value > bound.high)
    outside = [
        value for value in values if value < bound.low or value > bound.high
    ]
    return _Touch(low, high, len(values) - low - high, samples_of(outside))


def _extent(frame: Frame, key: str) -> tuple[float, float] | None:
    """获取指定列非空取值的最小值与最大值。Args: frame, key。"""
    values = [value for value in numbers_of(frame, key) if value is not None]
    return (min(values), max(values)) if values else None


def _null_count(frame: Frame, key: str) -> int:
    """统计指定列的空值单元格数。Args: frame, key。"""
    return sum(1 for value in numbers_of(frame, key) if value is None)
