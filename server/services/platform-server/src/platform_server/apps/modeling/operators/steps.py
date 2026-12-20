"""提供算子报告所需的分箱、时间轴占用、按列归因、样例截断与漏斗计算。

设计背景见 docs/MODELING_RESULT_VIEW_DESIGN.md §8.1。
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from itertools import pairwise
from typing import Any

from platform_server.apps.modeling.operators.reporting import (
    MAX_BINS,
    MAX_DTYPE_BEFORE,
    MAX_GAPS,
    MAX_OCCUPANCY,
    MAX_ROW_COLUMNS,
    MAX_SAMPLES,
    ColumnBins,
    Item,
)

MAX_SAMPLE_TEXT = 24  # 样例文本最大保留长度
RATIO_DIGITS = 6  # 比例保留小数位数
OCCUPANCY_DIGITS = 3  # 占用率保留小数位数
GAP_FACTOR = 3  # 判定断档的中位间隔倍数


@dataclass(frozen=True)
class Stage:
    """表示漏斗中的单个阶段计数。"""

    name: str
    value: int | None
    unit: str = ""
    note: str = ""


@dataclass(frozen=True)
class Spread:
    """表示单列数值的等宽分布及离轴计数。"""

    counts: list[float]
    low: float | None
    high: float | None
    off_count: int


@dataclass(frozen=True)
class AxisSpan:
    """表示时间轴的占用率、断档清单与中位间隔。"""

    occupancy: list[float]
    gaps: list[dict[str, Any]]
    step_ms: int | None


def funnel_of(stages: Sequence[Stage]) -> list[dict[str, Any]]:
    """将漏斗阶段序列转换为报告明细列表。Args: stages。"""
    return [
        {
            "name": stage.name,
            "value": stage.value,
            "unit": stage.unit,
            "note": stage.note,
        }
        for stage in stages
    ]


def spread_of(
    values: Sequence[float | None],
    *,
    buckets: int = MAX_BINS,
    low: float | None = None,
    high: float | None = None,
) -> Spread:
    """将数值序列划分为等宽分布桶并统计离轴数量。

    Args: values, buckets, low, high。
    """
    numbers = [
        value for value in values if value is not None and math.isfinite(value)
    ]
    off = len(values) - len(numbers)
    if not numbers:
        return Spread([], low, high, off)
    span_low = min(numbers) if low is None else low
    span_high = max(numbers) if high is None else high
    seats = 1 if span_high <= span_low else max(1, min(buckets, MAX_BINS))
    counts = [0.0] * seats
    width = (span_high - span_low) / seats
    for value in numbers:
        counts[_seat(value, span_low, width, seats)] += 1
    return Spread(counts, span_low, span_high, off)


def column_bins(
    key: str,
    spread: Spread,
    *,
    off_label: str = "空值",
    marks: Sequence[Item] = (),
    dropped: Sequence[float] = (),
) -> ColumnBins:
    """将单列分布转换为报告分箱条目。

    Args: key, spread, off_label, marks, dropped。
    """
    return ColumnBins(
        key=key,
        bins=spread.counts,
        low=spread.low,
        high=spread.high,
        marks=marks,
        dropped=dropped,
        off_axis=(
            None
            if spread.off_count <= 0
            else {"label": off_label, "count": spread.off_count}
        ),
    )


def dropped_bins(before: Spread, after: Spread) -> list[float]:
    """计算同一轴上各桶被剔除的行数。Args: before, after。"""
    kept = after.counts
    return [
        max(count - (kept[seat] if seat < len(kept) else 0.0), 0.0)
        for seat, count in enumerate(before.counts)
    ]


def axis_span(
    index: Sequence[int],
    *,
    slots: int = MAX_OCCUPANCY,
    factor: int = GAP_FACTOR,
) -> AxisSpan:
    """根据时间索引计算占用率序列与断档列表。Args: index, slots, factor。"""
    moments = sorted(index)
    step = _median_step(moments)
    if step is None or moments[-1] <= moments[0]:
        return AxisSpan([], [], step)
    seats = _seats_of(moments, step, slots)
    return AxisSpan(
        _occupancy(moments, step, seats), _gaps(moments, step, factor), step
    )


def by_column(
    counts: Mapping[str, int],
    *,
    whole: int = 0,
    limit: int = MAX_ROW_COLUMNS,
) -> list[dict[str, Any]]:
    """生成按数量降序截断的按列归因列表。Args: counts, whole, limit。"""
    ranked = sorted(
        ((key, count) for key, count in counts.items() if count > 0),
        key=lambda pair: (-pair[1], pair[0]),
    )
    return [
        {"key": key, "count": count, "ratio": ratio_of(count, whole)}
        for key, count in ranked[: max(0, min(limit, MAX_ROW_COLUMNS))]
    ]


def samples_of(
    values: Sequence[object],
    *,
    limit: int = MAX_SAMPLES,
    width: int = MAX_SAMPLE_TEXT,
) -> list[float | str | None]:
    """抽取并截断用于核对的样例值。Args: values, limit, width。"""
    return [
        _sample(value, width)
        for value in values[: max(0, min(limit, MAX_SAMPLES))]
    ]


def dtype_changes(
    before: Mapping[str, str],
    after: Mapping[str, str],
    *,
    limit: int | None = MAX_DTYPE_BEFORE,
) -> list[dict[str, Any]]:
    """对比并返回发生变更的列类型列表。Args: before, after, limit。"""
    changed = [
        {"key": key, "before": kind, "after": after[key]}
        for key, kind in before.items()
        if key in after and after[key] != kind
    ]
    return (
        changed
        if limit is None
        else changed[: max(0, min(limit, MAX_DTYPE_BEFORE))]
    )


def ratio_of(part: int, whole: int) -> float | None:
    """计算分子占分母的比例。Args: part, whole。"""
    return None if whole <= 0 else round(part / whole, RATIO_DIGITS)


def moment_text(moment_ms: int) -> str:
    """将毫秒时间戳格式化为 UTC RFC3339 字符串。Args: moment_ms。"""
    return datetime.fromtimestamp(moment_ms / 1000, UTC).isoformat()


def _seats_of(moments: Sequence[int], step: int, slots: int) -> int:
    """计算时间轴占用率的分格数量。Args: moments, step, slots。"""
    reach = int((moments[-1] - moments[0]) / step)
    return max(1, min(slots, MAX_OCCUPANCY, reach))


def _seat(value: float, low: float, width: float, seats: int) -> int:
    """计算数值对应的分桶索引。Args: value, low, width, seats。"""
    if width <= 0:
        return 0
    return min(seats - 1, max(0, int((value - low) / width)))


def _sample(value: object, width: int) -> float | str | None:
    """格式化并按最大宽度截断单个样例值。Args: value, width。"""
    if value is None:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    text = str(value)
    return text if len(text) <= width else f"{text[:width]}…"


def _median_step(moments: Sequence[int]) -> int | None:
    """计算相邻时刻的中位间隔。Args: moments。"""
    steps = sorted(
        later - earlier
        for earlier, later in pairwise(moments)
        if later > earlier
    )
    return steps[len(steps) // 2] if steps else None


def _occupancy(moments: Sequence[int], step: int, seats: int) -> list[float]:
    """计算各时间格的相对占用率。Args: moments, step, seats。"""
    width = (moments[-1] - moments[0]) / seats
    counts = [0] * seats
    for moment in moments:
        counts[min(seats - 1, int((moment - moments[0]) / width))] += 1
    due = max(width / step, 1.0)
    return [round(min(count / due, 1.0), OCCUPANCY_DIGITS) for count in counts]


def _gaps(
    moments: Sequence[int], step: int, factor: int
) -> list[dict[str, Any]]:
    """识别并按时长降序返回时间断档列表。Args: moments, step, factor。"""
    found = [
        {
            "since": earlier,
            "until": later,
            "missing": max(round((later - earlier) / step) - 1, 0),
        }
        for earlier, later in pairwise(moments)
        if later - earlier > step * factor
    ]
    found.sort(key=_width_of, reverse=True)
    return found[:MAX_GAPS]


def _width_of(gap: Mapping[str, Any]) -> int:
    """计算单个断档的时间跨度。Args: gap。"""
    return int(gap["until"]) - int(gap["since"])
