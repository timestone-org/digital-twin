"""提供 TDengine 三档分桶对齐、时区偏移切分与八档代数幺半群归并纯逻辑。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from lib.db import datetime_to_us
from lib.utils.timeutils import to_utc

type BucketMode = Literal["wall_grid", "timescale_tz"]

BUCKET_ORIGIN = datetime(2000, 1, 3)  # noqa: DTZ001  # 墙钟分桶基准原点
_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)  # Unix 纪元零点时刻
_ONE_US = timedelta(microseconds=1)  # 单微秒步长
_ZERO_SPAN = timedelta(0)  # 零时间跨度常量
_PROBE_STEP = timedelta(hours=12)  # 时区偏移跳变探测步长
_DST_MIN_PAD = timedelta(hours=2)  # 时区跳变检测边界余量下限
_MONTHS_PER_YEAR = 12  # 每年自然月数


@dataclass(frozen=True)
class OffsetSpan:
    """表示业务时区偏移保持恒定的左闭右开 UTC 时间段。"""

    since: datetime
    until: datetime
    offset: timedelta


@dataclass(frozen=True)
class BucketSlice:
    """表示单个待执行的分桶时间片段及其对齐方式。"""

    since: datetime
    until: datetime
    is_native: bool
    offset: timedelta


@dataclass(frozen=True)
class MonthSlice:
    """表示单个自然月桶身份及其裁剪后的真实查询窗口。"""

    bucket_ts: datetime
    since: datetime
    until: datetime


@dataclass
class BucketAccumulator:
    """承载单桶八档聚合的可结合代数幺半群状态。"""

    total_count: int = 0
    num_count: int = 0
    text_count: int = 0
    num_sum: float = 0.0
    num_min: float | None = None
    num_max: float | None = None
    first_num: float | None = None
    last_num: float | None = None
    first_text: str | None = None
    last_text: str | None = None

    def fold_sample(
        self, value_num: float | None, value_text: str | None
    ) -> None:
        """按时间升序并入单条原始样本读数。

        Args: value_num, value_text。
        """
        self.total_count += 1
        if value_num is not None:
            self.num_count += 1
            self.num_sum += value_num
            self.num_min = (
                value_num
                if self.num_min is None
                else min(self.num_min, value_num)
            )
            self.num_max = (
                value_num
                if self.num_max is None
                else max(self.num_max, value_num)
            )
            if self.first_num is None:
                self.first_num = value_num
            self.last_num = value_num
        if value_text is not None:
            self.text_count += 1
            if self.first_text is None:
                self.first_text = value_text
            self.last_text = value_text

    def merge_ordered(self, later: BucketAccumulator) -> None:
        """按时间先后顺序合并后续不重叠时间段产出的桶累加器。

        Args: later。
        """
        self.total_count += later.total_count
        self.num_count += later.num_count
        self.text_count += later.text_count
        self.num_sum += later.num_sum
        if later.num_min is not None:
            self.num_min = (
                later.num_min
                if self.num_min is None
                else min(self.num_min, later.num_min)
            )
        if later.num_max is not None:
            self.num_max = (
                later.num_max
                if self.num_max is None
                else max(self.num_max, later.num_max)
            )
        if self.first_num is None:
            self.first_num = later.first_num
        if later.last_num is not None:
            self.last_num = later.last_num
        if self.first_text is None:
            self.first_text = later.first_text
        if later.last_text is not None:
            self.last_text = later.last_text

    def average(self) -> float | None:
        """返回有效数值样本的平均值，无数值样本时返回空。"""
        if self.num_count <= 0:
            return None
        return self.num_sum / self.num_count

    def numeric_sum(self) -> float | None:
        """返回有效数值样本的总和，无数值样本时返回空。"""
        if self.num_count <= 0:
            return None
        return self.num_sum

    def in_bucket_delta(self) -> float | None:
        """返回桶内末值减首值的数值差，缺失时返回空。"""
        if self.first_num is None or self.last_num is None:
            return None
        return self.last_num - self.first_num


def interval_to_us(interval: timedelta) -> int:
    """将正时间跨度换算为微秒整数并校验合法性。Args: interval。"""
    microseconds = interval // _ONE_US
    if microseconds <= 0:
        raise ValueError("时间桶宽度必须大于零")
    return microseconds


def native_interval_clause(interval: timedelta, offset: timedelta) -> str:
    """生成固定时区偏移下与墙钟原点对齐的 TDengine INTERVAL 子句。

    Args: interval, offset。
    """
    interval_us = interval_to_us(interval)
    origin_utc = BUCKET_ORIGIN.replace(tzinfo=UTC) - offset
    offset_us = datetime_to_us(origin_utc) % interval_us
    if offset_us == 0:
        return f"INTERVAL({interval_us}u)"
    return f"INTERVAL({interval_us}u, {offset_us}u)"


def align_wall_bucket(
    moment: datetime, interval: timedelta, zone: ZoneInfo
) -> datetime:
    """将指定 UTC 时刻按业务时区墙钟原点对齐至可达桶起点。

    Args: moment, interval, zone。
    """
    local = to_utc(moment).astimezone(zone).replace(tzinfo=None)
    index = (local - BUCKET_ORIGIN) // interval
    label = BUCKET_ORIGIN + index * interval
    return max(
        label.replace(tzinfo=zone, fold=fold).astimezone(UTC) for fold in (0, 1)
    )


def align_timescale_bucket(
    moment: datetime, interval: timedelta, zone: ZoneInfo
) -> datetime:
    """按 TimescaleDB 三参 time_bucket 时区语义将时刻对齐至桶起点。

    Args: moment, interval, zone。
    """
    moment_utc = to_utc(moment)
    local = moment_utc.astimezone(zone).replace(tzinfo=None)
    index = (local - BUCKET_ORIGIN) // interval
    label = BUCKET_ORIGIN + index * interval
    bucket_utc = max(
        label.replace(tzinfo=zone, fold=fold).astimezone(UTC) for fold in (0, 1)
    )
    if bucket_utc > moment_utc:
        steps = (bucket_utc - moment_utc + interval - _ONE_US) // interval
        bucket_utc -= steps * interval
    return bucket_utc


def align_bucket(
    moment: datetime,
    interval: timedelta,
    zone: ZoneInfo,
    *,
    mode: BucketMode = "wall_grid",
) -> datetime:
    """按指定分桶语义模式将时刻对齐至对应桶起点。

    Args: moment, interval, zone, mode。
    """
    if mode == "timescale_tz":
        return align_timescale_bucket(moment, interval, zone)
    return align_wall_bucket(moment, interval, zone)


def offset_spans(
    since: datetime, until: datetime, zone: ZoneInfo
) -> tuple[OffsetSpan, ...]:
    """将左闭右开时间区间按业务时区偏移变化切分为恒定偏移段。

    Args: since, until, zone。
    """
    since_utc = to_utc(since)
    until_utc = to_utc(until)
    if until_utc <= since_utc:
        return ()
    found: list[OffsetSpan] = []
    cursor = since_utc
    begin = since_utc
    offset = _utc_offset(since_utc, zone)
    while cursor < until_utc:
        probe = min(cursor + _PROBE_STEP, until_utc)
        following = _utc_offset(probe, zone)
        if following != offset:
            edge = _find_transition(cursor, probe, zone)
            found.append(OffsetSpan(begin, edge, offset))
            begin = edge
            offset = following
        cursor = probe
    if begin < until_utc:
        found.append(OffsetSpan(begin, until_utc, offset))
    return tuple(found)


def plan_bucket_slices(
    since: datetime,
    until: datetime,
    interval: timedelta,
    zone: ZoneInfo,
    *,
    mode: BucketMode = "wall_grid",
) -> tuple[BucketSlice, ...]:
    """规划分桶执行片段，恒定偏移段直推原生聚合，跳变邻域回落样本归并。

    Args: since, until, interval, zone, mode。
    """
    since_utc = to_utc(since)
    until_utc = to_utc(until)
    if until_utc <= since_utc:
        return ()
    pad = max(interval, _DST_MIN_PAD)
    expanded = offset_spans(since_utc - pad, until_utc + pad, zone)
    if len(expanded) == 1 or (
        mode == "timescale_tz"
        and _is_continuous_timescale_span(expanded, interval)
    ):
        return (
            BucketSlice(
                since=since_utc,
                until=until_utc,
                is_native=True,
                offset=expanded[0].offset,
            ),
        )
    dirty_bounds = _merge_intervals(
        _dirty_windows(expanded, since_utc, until_utc, interval)
    )
    return _assemble_slices(since_utc, until_utc, expanded, dirty_bounds)


def _is_continuous_timescale_span(
    expanded: tuple[OffsetSpan, ...], interval: timedelta
) -> bool:
    """判断三参时区分桶在全部夏令时跳变处是否保持原生连续偏移不变。

    Args: expanded, interval。
    """
    for index in range(1, len(expanded)):
        previous = expanded[index - 1]
        current = expanded[index]
        jump = abs(current.offset - previous.offset)
        if jump % interval != _ZERO_SPAN:
            return False
        local_before = (current.since + previous.offset).replace(tzinfo=None)
        if (local_before - BUCKET_ORIGIN) % interval != _ZERO_SPAN:
            return False
    return True


def month_slices(
    since: datetime, until: datetime, zone: ZoneInfo
) -> tuple[MonthSlice, ...]:
    """按业务时区自然月界将查询窗口切分为有序月度切片序列。

    Args: since, until, zone。
    """
    since_utc = to_utc(since)
    until_utc = to_utc(until)
    if until_utc <= since_utc:
        return ()
    local_start = since_utc.astimezone(zone)
    year = local_start.year
    month = local_start.month
    slices: list[MonthSlice] = []
    while True:
        month_start = _local_month_start(year, month, zone)
        next_year, next_month = _next_month(year, month)
        next_start = _local_month_start(next_year, next_month, zone)
        if month_start >= until_utc:
            break
        clipped_start = max(since_utc, month_start)
        clipped_end = min(until_utc, next_start)
        if clipped_start < clipped_end:
            slices.append(
                MonthSlice(
                    bucket_ts=month_start,
                    since=clipped_start,
                    until=clipped_end,
                )
            )
        year, month = next_year, next_month
    return tuple(slices)


def _utc_offset(moment: datetime, zone: ZoneInfo) -> timedelta:
    """获取指定时刻在目标时区下的 UTC 偏移量。Args: moment, zone。"""
    offset = moment.astimezone(zone).utcoffset()
    if offset is None:
        raise ValueError("时区缺少有效 UTC 偏移")
    return offset


def _find_transition(
    left: datetime, right: datetime, zone: ZoneInfo
) -> datetime:
    """二分定位相邻偏移段之间的跳变右开时刻。Args: left, right, zone。"""
    before = _utc_offset(left, zone)
    while right - left > _ONE_US:
        middle = left + ((right - left) // _ONE_US // 2) * _ONE_US
        if _utc_offset(middle, zone) == before:
            left = middle
        else:
            right = middle
    return right


def _dirty_windows(
    expanded: tuple[OffsetSpan, ...],
    since_utc: datetime,
    until_utc: datetime,
    interval: timedelta,
) -> list[tuple[datetime, datetime]]:
    """计算受夏令时跳变影响的边界窗口并与查询范围求交。

    Args: expanded, since_utc, until_utc, interval。
    """
    dirty: list[tuple[datetime, datetime]] = []
    for index in range(1, len(expanded)):
        previous = expanded[index - 1]
        current = expanded[index]
        jump = abs(current.offset - previous.offset)
        radius = max(interval, jump)
        left = max(since_utc, current.since - radius)
        right = min(until_utc, current.since + radius)
        if left < right:
            dirty.append((left, right))
    return dirty


def _merge_intervals(
    intervals: list[tuple[datetime, datetime]],
) -> list[tuple[datetime, datetime]]:
    """合并重叠或首尾相接的时间区间。Args: intervals。"""
    if not intervals:
        return []
    merged: list[tuple[datetime, datetime]] = []
    for left, right in sorted(intervals):
        if merged and left <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], right))
        else:
            merged.append((left, right))
    return merged


def _assemble_slices(
    since_utc: datetime,
    until_utc: datetime,
    expanded: tuple[OffsetSpan, ...],
    dirty_bounds: list[tuple[datetime, datetime]],
) -> tuple[BucketSlice, ...]:
    """将干净恒定偏移段与跳变边界段按时间顺序组装为切片序列。

    Args: since_utc, until_utc, expanded, dirty_bounds。
    """
    slices: list[BucketSlice] = []
    cursor = since_utc
    for dirty_left, dirty_right in dirty_bounds:
        if cursor < dirty_left:
            slices.extend(_native_slices(cursor, dirty_left, expanded))
        slices.append(
            BucketSlice(
                since=dirty_left,
                until=dirty_right,
                is_native=False,
                offset=timedelta(0),
            )
        )
        cursor = dirty_right
    if cursor < until_utc:
        slices.extend(_native_slices(cursor, until_utc, expanded))
    return tuple(slices)


def _native_slices(
    since_utc: datetime,
    until_utc: datetime,
    expanded: tuple[OffsetSpan, ...],
) -> list[BucketSlice]:
    """按恒定偏移段切分干净时间区间为原生下推片段。

    Args: since_utc, until_utc, expanded。
    """
    found: list[BucketSlice] = []
    for span in expanded:
        left = max(since_utc, span.since)
        right = min(until_utc, span.until)
        if left < right:
            found.append(
                BucketSlice(
                    since=left,
                    until=right,
                    is_native=True,
                    offset=span.offset,
                )
            )
    return found


def _local_month_start(year: int, month: int, zone: ZoneInfo) -> datetime:
    """计算目标业务时区指定年月的月初零点 UTC 时刻。

    Args: year, month, zone。
    """
    local = datetime(year, month, 1, 0, 0, 0)  # noqa: DTZ001
    return max(
        local.replace(tzinfo=zone, fold=fold).astimezone(UTC) for fold in (0, 1)
    )


def _next_month(year: int, month: int) -> tuple[int, int]:
    """计算下一个自然月的年份与月份。Args: year, month。"""
    if month == _MONTHS_PER_YEAR:
        return year + 1, 1
    return year, month + 1
