"""标准化、独热编码与特征筛选的结果报告块构建能力。"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from statistics import median
from typing import Any

from platform_server.apps.modeling.operators.frame import Frame, numbers_of
from platform_server.apps.modeling.operators.reporting import (
    MAX_BIN_COLUMNS,
    MAX_CELL_COLUMNS,
    NOTE_ALERT,
    NOTE_HINT,
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    CellChange,
    ColumnChange,
    Item,
    ReportBlock,
    Scale,
    annotated,
    bins_block,
    breakdown_block,
    cells_block,
    columns_block,
    fits_block,
)
from platform_server.apps.modeling.operators.steps import (
    column_bins,
    ratio_of,
    samples_of,
    spread_of,
)

PORT = "frame"  # 报告挂载的输出端口
_POINTS = ("min", "p50", "mean", "max")  # 分布摘要统计点

# 常量列跳过原因
SKIPPED_SCALE_REASON = "训练行上这一列只有一个取值，按配置原样放过、没有缩放"
MEAN_NOTE = (  # 缩放均值说明
    "μ 只在训练行上学、列统计却在整帧上算，"
    "所以缩放之后界面上这一列的均值不会正好是 0"
)
UNIT_NOTE = "这几列缩放后没有量纲，原来的单位已经一并清掉"  # 单位清除说明
MISS_NOTE = (  # 未命中类别说明
    "一个类目都没命中的行分两种：未见过的类目（含被 keep_top 砍掉的那几个）"
    "与本来就是空。两种都落全零，但前者要调类目上限、后者要先填缺失"
)
DEGRADED_REASON = (  # 筛选退化原因
    "图里下游的切分不是恰好一个（一个都没有，或者有两个），"
    "这一步于是在整帧上排名——测试行的信息进了这份排名，"
    "上游带拟合的算子也跟着在整帧上拟合"
)
CORRELATION_FALLBACK_ALERT = (  # 相关性筛选退化告警
    "下游没有切分、拿不到目标列，相关性筛选退化成了方差筛选——"
    "要按相关性筛，请在下游接一个切分算子"
)
VARIANCE_HINT = (  # 方差筛选量纲提示
    "方差对量纲敏感，单位大的列方差天然大。"
    "如果上游没有标准化，这份排名看起来更像是「单位大的那几列」"
)

SCORE_LABELS = {  # 筛选评分口径名称
    "variance": "方差",
    "correlation": "与目标列相关性的绝对值",
}


@dataclass(frozen=True)
class ScaleRun:
    """记录单次标准化的输入输出与拟合信息。"""

    source: Frame
    result: Frame
    keys: tuple[str, ...]
    scales: Mapping[str, Mapping[str, float]]
    fit_rows: Mapping[str, int]
    train_rows: int
    method: str


@dataclass(frozen=True)
class OneHotRun:
    """记录单次独热编码的输入输出与类别信息。"""

    source: Frame
    result: Frame
    keys: tuple[str, ...]
    categories: Mapping[str, Sequence[str]]
    ranked: Mapping[str, Sequence[tuple[str, int]]]
    train_rows: int


@dataclass(frozen=True)
class SelectRun:
    """记录单次特征筛选的候选分数与筛选结果。"""

    result: Frame
    candidates: tuple[str, ...]
    scores: Mapping[str, float]
    kept: Sequence[str]
    removed: Sequence[str]
    method: str
    top_k: int
    train_rows: int
    is_degraded: bool
    is_fallback: bool = False


def scale_blocks(run: ScaleRun) -> tuple[ReportBlock, ...]:
    """构建标准化报告块集合。Args: run。"""
    return (_scale_cells(run), _scale_fits(run), _scale_bins(run))


def one_hot_blocks(run: OneHotRun) -> tuple[ReportBlock, ...]:
    """构建独热编码报告块集合。Args: run。"""
    misses = {key: _misses_of(run, key) for key in run.keys}
    return (
        _one_hot_columns(run),
        _one_hot_breakdown(run),
        _hinted(_one_hot_fits(run, misses), (MISS_NOTE,)),
    )


def select_blocks(run: SelectRun) -> tuple[ReportBlock, ...]:
    """构建特征筛选报告块集合。Args: run。"""
    return (_select_columns(run), _select_breakdown(run))


@dataclass(frozen=True)
class _Misses:
    """记录单列命中、未见过与空值的行数统计。"""

    hit: int
    unseen: int
    blank: int


def _scale_cells(run: ScaleRun) -> ReportBlock:
    """构建特征缩放数量统计块。Args: run。"""
    counted = [
        (key, _present_count(run.source, key))
        for key in run.keys
        if key in run.scales
    ]
    counted.sort(key=lambda pair: (-pair[1], pair[0]))
    block = cells_block(
        BlockAt(zone="step", title="特征缩放统计", port=PORT, tier=TIER_SCALAR),
        [
            CellChange(
                key=key,
                changed=count,
                samples=samples_of(_present(run.source, key)),
            )
            for key, count in counted[:MAX_CELL_COLUMNS]
        ],
    )
    return _hinted(block, (MEAN_NOTE, *_unit_note(run)))


def _unit_note(run: ScaleRun) -> tuple[str, ...]:
    """按是否存在原单位生成单位清除提示。Args: run。"""
    worn = any(
        run.source.column_of(key).unit for key in run.keys if key in run.scales
    )
    return (UNIT_NOTE,) if worn else ()


def _scale_fits(run: ScaleRun) -> ReportBlock:
    """构建逐列尺度参数表报告块。Args: run。"""
    return fits_block(
        BlockAt(zone="table", title="逐列尺度", port=PORT, tier=TIER_SMALL),
        method=run.method,
        train_rows=run.train_rows,
        total_rows=run.source.row_count,
        by_column=[_scale_row(run, key) for key in run.keys],
    )


def _scale_row(run: ScaleRun, key: str) -> Item:
    """构建单列尺度表条目。Args: run, key。"""
    scale = run.scales.get(key)
    return {
        "key": key,
        "params": {
            "center": None if scale is None else scale["center"],
            "scale": None if scale is None else scale["scale"],
            "fit_rows": run.fit_rows.get(key),
            **_four_points(numbers_of(run.source, key), "before"),
            **_four_points(numbers_of(run.result, key), "after"),
        },
        "skipped_reason": "" if scale is not None else SKIPPED_SCALE_REASON,
    }


def _scale_bins(run: ScaleRun) -> ReportBlock:
    """构建缩放前数值分布直方图报告块。Args: run。"""
    keys = [key for key in run.keys if key in run.scales]
    keys.sort(key=lambda key: (-run.scales[key]["scale"], key))
    return bins_block(
        BlockAt(
            zone="charts",
            title="缩放前分布",
            port=PORT,
            tier=TIER_LARGE,
            is_primary=True,
        ),
        [
            column_bins(
                key,
                spread_of(numbers_of(run.source, key)),
                marks=_scale_marks(run, key),
            )
            for key in keys[:MAX_BIN_COLUMNS]
        ],
    )


def _scale_marks(run: ScaleRun, key: str) -> tuple[Item, ...]:
    """生成单列分布图的缩放参考线。Args: run, key。"""
    center = run.scales[key]["center"]
    span = run.scales[key]["scale"]
    if run.method == "minmax":
        return (
            {"at": center, "label": "压到 0", "intent": "info"},
            {"at": center + span, "label": "压到 1", "intent": "info"},
        )
    return (
        {"at": center - span, "label": "z = −1", "intent": "info"},
        {"at": center, "label": "z = 0（μ）", "intent": "info"},
        {"at": center + span, "label": "z = +1", "intent": "info"},
    )


def _one_hot_columns(run: OneHotRun) -> ReportBlock:
    """构建独热编码前后列变更报告块。Args: run。"""
    made = [
        f"{key}={category}"
        for key in run.keys
        for category in run.categories.get(key, ())
    ]
    return columns_block(
        BlockAt(
            zone="step", title="编码前后列对比", port=PORT, tier=TIER_SMALL
        ),
        ColumnChange(
            added=made,
            removed=[key for key in run.keys if key in run.categories],
            kept=len(run.result.columns),
            reason=f"{len(run.categories)} 列编成 {len(made)} 个 0/1 列",
        ),
    )


def _one_hot_breakdown(run: OneHotRun) -> ReportBlock:
    """构建各类目命中行数分布报告块。Args: run。"""
    return breakdown_block(
        BlockAt(
            zone="charts",
            title="类目命中",
            port=PORT,
            tier=TIER_SMALL,
            is_primary=True,
        ),
        Scale(label="命中行数", unit="行"),
        [
            _category_item(run, key, category, count)
            for key in run.keys
            for category, count in run.ranked.get(key, ())
        ],
    )


def _category_item(run: OneHotRun, key: str, category: str, count: int) -> Item:
    """构建单个类目的命中与频次明细项。Args: run, key, category, count。"""
    kept = list(run.categories.get(key, ()))
    hits = _hit_count(run.source, key, category)
    return {
        "name": f"{key}={category}",
        "value": hits,
        "spread": None,
        "ratio": ratio_of(hits, run.source.row_count),
        "fit_count": count,
        "kept": category in kept,
        "position": kept.index(category) if category in kept else None,
    }


def _one_hot_fits(run: OneHotRun, misses: Mapping[str, _Misses]) -> ReportBlock:
    """构建独热编码逐列类目清单报告块。Args: run, misses。"""
    return fits_block(
        BlockAt(zone="table", title="类目清单", port=PORT, tier=TIER_SMALL),
        method="keep_top",
        train_rows=run.train_rows,
        total_rows=run.source.row_count,
        by_column=[_one_hot_row(run, key, misses[key]) for key in run.keys],
    )


def _one_hot_row(run: OneHotRun, key: str, miss: _Misses) -> Item:
    """构建单列类目清单条目。Args: run, key, miss。"""
    found = len(run.ranked.get(key, ()))
    kept = len(run.categories.get(key, ()))
    return {
        "key": key,
        "params": {
            "categories": found,
            "kept": kept,
            "cut": found - kept,
            "hit_rows": miss.hit,
            "unseen_rows": miss.unseen,
            "blank_rows": miss.blank,
            "unseen_ratio": ratio_of(miss.unseen, run.source.row_count),
            "blank_ratio": ratio_of(miss.blank, run.source.row_count),
        },
        "skipped_reason": "",
    }


def _select_columns(run: SelectRun) -> ReportBlock:
    """构建特征筛选列保留与淘汰报告块。Args: run。"""
    block = columns_block(
        BlockAt(zone="step", title="保留与淘汰", port=PORT, tier=TIER_SMALL),
        ColumnChange(
            removed=list(run.removed),
            kept=len(run.result.columns),
            reason=(
                f"在 {run.train_rows} 行训练行上按"
                f"{SCORE_LABELS.get(run.method, run.method)}"
                f"给 {len(run.candidates)} 个候选列打分，"
                f"留下前 {len(run.kept)} 列"
            ),
        ),
    )
    if run.is_fallback:
        block = annotated(block, NOTE_ALERT, (CORRELATION_FALLBACK_ALERT,))
    return _hinted(_flagged(block, run.is_degraded), _select_hints(run.method))


def _select_hints(method: str) -> tuple[str, ...]:
    """返回指定筛选方式对应的提示文本。Args: method。"""
    return (VARIANCE_HINT,) if method == "variance" else ()


def _select_breakdown(run: SelectRun) -> ReportBlock:
    """构建特征打分排行报告块。Args: run。"""
    ranked = sorted(run.candidates, key=lambda key: (-run.scores[key], key))
    kept = set(run.kept)
    return breakdown_block(
        BlockAt(
            zone="charts",
            title="打分排行",
            port=PORT,
            tier=TIER_SMALL,
            is_primary=True,
        ),
        Scale(
            label=SCORE_LABELS.get(run.method, run.method),
            baseline=_cut_score(run),
        ),
        [
            {
                "name": key,
                "value": run.scores[key],
                "spread": None,
                "kept": key in kept,
                "rank": rank + 1,
            }
            for rank, key in enumerate(ranked)
        ],
    )


def _cut_score(run: SelectRun) -> float | None:
    """计算保留列中的最低分数。Args: run。"""
    scores = [run.scores[key] for key in run.kept if key in run.scores]
    return min(scores) if scores else None


def _misses_of(run: OneHotRun, key: str) -> _Misses:
    """统计指定列的命中、未见过与空值行数。Args: run, key。"""
    kept = set(run.categories.get(key, ()))
    hit = 0
    blank = 0
    for value in run.source.values_of(key):
        if value is None:
            blank += 1
        elif str(value) in kept:
            hit += 1
    return _Misses(hit, run.source.row_count - hit - blank, blank)


def _hit_count(frame: Frame, key: str, category: str) -> int:
    """统计指定类目在帧中的命中行数。Args: frame, key, category。"""
    return sum(
        1
        for value in frame.values_of(key)
        if value is not None and str(value) == category
    )


def _four_points(values: Sequence[float | None], prefix: str) -> dict[str, Any]:
    """计算序列的最小值、中位数、均值与最大值。Args: values, prefix。"""
    present = [
        value for value in values if value is not None and math.isfinite(value)
    ]
    if not present:
        return {f"{prefix}_{name}": None for name in _POINTS}
    ordered = sorted(present)
    return {
        f"{prefix}_min": ordered[0],
        f"{prefix}_p50": median(ordered),
        f"{prefix}_mean": sum(ordered) / len(ordered),
        f"{prefix}_max": ordered[-1],
    }


def _present(frame: Frame, key: str) -> list[float]:
    """提取指定列的非空数值列表。Args: frame, key。"""
    return [value for value in numbers_of(frame, key) if value is not None]


def _present_count(frame: Frame, key: str) -> int:
    """统计指定列的非空数值个数。Args: frame, key。"""
    return len(_present(frame, key))


def _hinted(block: ReportBlock, notes: Sequence[str]) -> ReportBlock:
    """为报告块附加提示说明。Args: block, notes。"""
    return annotated(block, NOTE_HINT, notes)


def _flagged(block: ReportBlock, is_degraded: bool) -> ReportBlock:
    """为报告块标记退化状态与说明原因。Args: block, is_degraded。"""
    return replace(
        block,
        payload={
            **block.payload,
            "degraded": is_degraded,
            "degraded_reason": DEGRADED_REASON if is_degraded else "",
        },
    )
