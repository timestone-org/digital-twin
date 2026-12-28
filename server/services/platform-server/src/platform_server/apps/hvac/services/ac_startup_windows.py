"""开机前分钟历史室内外温湿度窗口统计特征计算服务。"""

import math
from collections.abc import Sequence
from datetime import datetime

from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
)
from platform_server.apps.hvac.services.ac_room_configuration import BoundUnit
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.apps.hvac.services.ac_startup_frames import (
    is_plausible_celsius,
    to_finite_float,
)

MAX_HUMIDITY = 100  # 湿度上限（百分比）
PERIODS = (5, 15, 30)  # 统计窗口时长集合（分钟）
SIGNALS = (  # 参与统计的温湿度信号名
    METRIC_WORKSHOP_TEMP,
    METRIC_WORKSHOP_HUMIDITY,
    "outdoor_temp",
    "outdoor_humidity",
)
STATS = ("mean", "slope", "range", "count")  # 窗口聚合统计量名
WINDOW_COLUMNS = tuple(  # 展开后的全部窗口特征列名
    f"pre_{period}m_{signal}_{stat}"
    for period in PERIODS
    for signal in SIGNALS
    for stat in STATS
)


def _value(row: SourceRow, key: str) -> float | None:
    """提取并校验单行中指定信号的有效数值。Args: row, key。"""
    value = to_finite_float(row.values.get(key))
    if value is None:
        return None
    if (
        key in (METRIC_WORKSHOP_TEMP, METRIC_WORKSHOP_HUMIDITY)
        and to_finite_float(row.values.get(METRIC_WORKSHOP_TEMP)) == 0
    ):
        return None
    valid = (
        is_plausible_celsius(value)
        if key in (METRIC_WORKSHOP_TEMP, "outdoor_temp")
        else 0 <= value <= MAX_HUMIDITY
    )
    return value if valid else None


def _buckets(at: datetime, rows: Sequence[SourceRow]) -> dict[int, SourceRow]:
    """按目标时刻前的分钟偏移归档样本行。Args: at, rows。"""
    latest: dict[int, SourceRow] = {}
    for row in rows:
        age = (at - row.ts).total_seconds()
        if 0 < age <= PERIODS[-1] * 60:
            minute = 1 - math.ceil(age / 60)
            if minute not in latest or row.ts > latest[minute].ts:
                latest[minute] = row
    return latest


def _stats(
    points: list[tuple[int, float]],
) -> tuple[float, float, float, float]:
    """计算序列的均值、斜率、极差与样本数。Args: points。"""
    if not points:
        return math.nan, math.nan, math.nan, 0.0
    count = len(points)
    xs, ys = zip(*points, strict=True)
    xbar, mean = sum(xs) / count, sum(ys) / count
    variance = sum((x - xbar) ** 2 for x in xs)
    slope = (
        sum((x - xbar) * (y - mean) for x, y in points) / variance
        if variance
        else math.nan
    )
    return mean, slope, max(ys) - min(ys), float(count)


def summarize(
    at: datetime, histories: Sequence[Sequence[SourceRow]]
) -> dict[str, float]:
    """汇总开机前各时段室内外温湿度统计特征。Args: at, histories。"""
    units = [_buckets(at, rows) for rows in histories]
    summary: dict[str, float] = {}
    for signal in SIGNALS:
        points: list[tuple[int, float]] = []
        for minute in sorted({m for unit in units for m in unit}):
            values = [
                v
                for unit in units
                if minute in unit
                and (v := _value(unit[minute], signal)) is not None
            ]
            if values and (
                signal.startswith("outdoor_") or len(values) == len(units)
            ):
                value = (
                    values[0]
                    if signal.startswith("outdoor_")
                    else sum(values) / len(values)
                )
                points.append((minute, value))
        for period in PERIODS:
            stats = _stats([(t, v) for t, v in points if t > -period])
            summary.update(
                (f"pre_{period}m_{signal}_{k}", v)
                for k, v in zip(STATS, stats, strict=True)
            )
    return summary


async def startup_windows(
    reader: AcSourceReader,
    units: Sequence[BoundUnit],
    moments: Sequence[datetime],
) -> dict[datetime, dict[str, float]]:
    """批量读取并计算多个时刻的开机前窗口统计特征。

    Args: reader, units, moments。
    """
    objects = sorted(units, key=lambda bound: bound.unit.serial)
    described = await reader.describe_many(
        [bound.source_object for bound in objects]
    )
    columns: dict[str, tuple[str, ...]] = {}
    for bound in objects:
        if bound.source_object in columns:
            continue
        present = {
            key.lower()
            for key in described.get(bound.source_object.lower(), {})
        }
        columns[bound.source_object] = tuple(
            key
            for key in SIGNALS
            if key in present or not key.startswith("outdoor_")
        )
    result: dict[datetime, dict[str, float]] = {}
    for start in range(0, len(moments), 64):
        batch = moments[start : start + 64]
        by_unit = [
            await reader.startup_history(
                bound.source_object, batch, columns[bound.source_object]
            )
            for bound in objects
        ]
        for at in batch:
            result[at] = summarize(at, [rows.get(at, []) for rows in by_unit])
    return result
