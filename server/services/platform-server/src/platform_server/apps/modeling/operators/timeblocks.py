"""生成时间特征步骤的新增列、时区口径与各档取值分布报告块。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from platform_server.apps.modeling.operators.frame import Frame, numbers_of
from platform_server.apps.modeling.operators.reporting import (
    NOTE_ALERT,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    ColumnChange,
    Item,
    ReportBlock,
    Scale,
    TimeAxis,
    annotated,
    axis_block,
    breakdown_block,
    columns_block,
)
from platform_server.apps.modeling.operators.steps import moment_text, ratio_of

PORT = "frame"  # 输出端口名
PART_LABELS: Mapping[str, str] = {  # 各时间成分显示名称
    "hour": "小时",
    "dayofweek": "星期",
    "month": "月份",
    "dayofyear": "年内第几天",
    "is_weekend": "是否周末",
}
PART_DAYOFYEAR = "dayofyear"  # 年内第几天成分键
# 星期显示名称
_WEEKDAYS = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")
_DOMAINS: Mapping[str, tuple[int, ...]] = {  # 各时间成分完整取值域
    "hour": tuple(range(24)),
    "dayofweek": tuple(range(7)),
    "month": tuple(range(1, 13)),
    PART_DAYOFYEAR: tuple(range(1, 13)),
    "is_weekend": (0, 1),
}

TZ_ALERT = (  # 固定偏移时区提示文案
    "小时 / 星期 / 月份都按业务时区 {zone} 算，不按 UTC："
    "口径差一个时区，这几列整体偏几个小时，而每个数看着都在正常范围里"
)


@dataclass(frozen=True)
class TimeRun:
    """时间特征步骤的执行摘要。"""

    #: 生成的列名，与 `parts` 同序
    made: tuple[str, ...]
    parts: tuple[str, ...]
    #: 输出数据帧
    result: Frame
    #: 各行所属本地月份
    months: tuple[int, ...]
    tz_offset_minutes: int
    #: 实际覆盖的时刻区间（UTC 毫秒）
    span: tuple[int, int] | None
    business_timezone: str | None = None

    @property
    def timezone_label(self) -> str:
        """返回展示用的时区标识。"""
        return self.business_timezone or tz_text(self.tz_offset_minutes)


def time_blocks(run: TimeRun) -> tuple[ReportBlock, ...]:
    """生成时间特征步骤的结果报告块。Args: run。"""
    return (_time_columns(run), _time_axis(run), _time_breakdown(run))


def _time_columns(run: TimeRun) -> ReportBlock:
    """生成新增列报告块。Args: run。"""
    return columns_block(
        BlockAt(zone="step", title="新增列", port=PORT, tier=TIER_SMALL),
        ColumnChange(
            added=list(run.made),
            kept=len(run.result.columns),
            reason=(
                f"按业务时区 {run.timezone_label} "
                f"从每一行的时刻造了 {len(run.made)} 列"
            ),
        ),
    )


def _time_axis(run: TimeRun) -> ReportBlock:
    """生成时区口径与时间范围报告块。Args: run。"""
    span = run.span
    block = axis_block(
        BlockAt(zone="step", title="时区口径", port=PORT, tier=TIER_SCALAR),
        TimeAxis(
            tz_offset_minutes=(
                0 if run.business_timezone else run.tz_offset_minutes
            ),
            actual_since=None if span is None else moment_text(span[0]),
            actual_until=None if span is None else moment_text(span[1]),
        ),
    )
    text = (
        f"按业务时区 {run.business_timezone} 逐行取时间特征，时间轴显示 UTC"
        if run.business_timezone
        else TZ_ALERT.format(zone=run.timezone_label)
    )
    return _alerted(block, (text,))


def _time_breakdown(run: TimeRun) -> ReportBlock:
    """生成各时间成分取值分布报告块。Args: run。"""
    items: list[Item] = []
    for part, key in zip(run.parts, run.made, strict=True):
        items.extend(_part_items(run, part, key))
    return breakdown_block(
        BlockAt(
            zone="charts",
            title="各档取值分布",
            port=PORT,
            tier=TIER_SMALL,
            is_primary=True,
        ),
        Scale(label="行数", unit="行"),
        items,
    )


def _part_items(run: TimeRun, part: str, key: str) -> list[Item]:
    """生成单个时间成分各分档的分布项。Args: run, part, key。"""
    counted = _counted(
        run.months if part == PART_DAYOFYEAR else _integers(run.result, key)
    )
    label = PART_LABELS.get(part, part)
    return [
        {
            "name": f"{label}·{_bucket_text(part, bucket)}",
            "value": counted.get(bucket, 0),
            "spread": None,
            "part": part,
            "bucket": bucket,
            "ratio": ratio_of(counted.get(bucket, 0), run.result.row_count),
        }
        for bucket in _DOMAINS.get(part, ())
    ]


def tz_text(minutes: int) -> str:
    """将分钟偏移格式化为 UTC 偏移文本。Args: minutes。"""
    sign = "-" if minutes < 0 else "+"
    span = abs(minutes)
    return f"UTC{sign}{span // 60:02d}:{span % 60:02d}"


def _integers(frame: Frame, key: str) -> list[int]:
    """提取指定列中的非空整数取值。Args: frame, key。"""
    return [int(value) for value in numbers_of(frame, key) if value is not None]


def _counted(values: Sequence[int]) -> dict[int, int]:
    """统计整数序列中各取值的出现次数。Args: values。"""
    tally: dict[int, int] = {}
    for value in values:
        tally[value] = tally.get(value, 0) + 1
    return tally


def _bucket_text(part: str, bucket: int) -> str:
    """返回指定时间分档的显示名称。Args: part, bucket。"""
    if part == "hour":
        return f"{bucket} 时"
    if part == "dayofweek":
        return _WEEKDAYS[bucket % len(_WEEKDAYS)]
    if part == "is_weekend":
        return "周末" if bucket == 1 else "工作日"
    return f"{bucket} 月"


def _alerted(block: ReportBlock, alerts: Sequence[str]) -> ReportBlock:
    """为报告块附加告警提示。Args: block, alerts。"""
    return annotated(block, NOTE_ALERT, alerts)
