"""提供墙钟桶身份网格、样本时间区间映射与关闭前沿计算能力。"""

from __future__ import annotations

import heapq
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from lib.utils.timeutils import to_utc
from platform_server.apps.dataset.services.bucket_offsets import (
    OffsetSegment as _OffsetSegment,
)
from platform_server.apps.dataset.services.bucket_offsets import (
    datetime_boundary as _datetime_boundary,
)
from platform_server.apps.dataset.services.bucket_offsets import (
    offset_segments as _segments,
)

BUCKET_ORIGIN = datetime(2000, 1, 3)  # noqa: DTZ001  # 墙钟桶网格原点
_UTC_ORIGIN = BUCKET_ORIGIN.replace(tzinfo=UTC)  # UTC 对齐原点
_EPSILON = timedelta(microseconds=1)  # 最小时间步长
_MARGIN = timedelta(days=2)  # 时区跳变搜索余量


@dataclass(frozen=True)
class BucketDescriptor:
    """描述单个桶身份对应的真实样本时间范围。"""

    identity: datetime
    source_start: datetime
    close_at: datetime


@dataclass(frozen=True)
class _IdentityRun:
    """表示一段连续的同周期桶身份区间。"""

    first: datetime
    last: datetime


@dataclass(frozen=True)
class BucketSelection:
    """表示由等差区间段组成的稀疏桶身份集合。"""

    runs: tuple[_IdentityRun, ...]
    interval: timedelta

    @property
    def count(self) -> int:
        """获取集合中的桶身份总数。"""
        return sum(
            (run.last - run.first) // self.interval + 1 for run in self.runs
        )

    @property
    def first(self) -> datetime:
        """获取集合中最早的桶身份。"""
        if not self.runs:
            raise ValueError("桶集合为空")
        return min(run.first for run in self.runs)

    @property
    def last(self) -> datetime:
        """获取集合中最晚的桶身份。"""
        if not self.runs:
            raise ValueError("桶集合为空")
        return max(run.last for run in self.runs)

    def between(self, first: datetime, last: datetime) -> BucketSelection:
        """按闭区间裁剪桶身份集合。

        Args: first, last。
        """
        first, last = to_utc(first), to_utc(last)
        clipped = (
            _clip_run(run, first, last, self.interval) for run in self.runs
        )
        return BucketSelection(
            tuple(run for run in clipped if run is not None), self.interval
        )

    def rank(self, identity: datetime) -> int:
        """统计集合中不晚于指定身份的桶数量。

        Args: identity。
        """
        identity = to_utc(identity)
        return sum(
            max(
                0,
                (min(identity, run.last) - run.first) // self.interval + 1,
            )
            for run in self.runs
        )

    def at(self, index: int) -> datetime:
        """按升序索引获取对应的桶身份。

        Args: index。
        """
        if not 0 <= index < self.count:
            raise IndexError("桶序号超出范围")
        left, right = self.first, self.last
        while left < right:
            middle = left + ((right - left) // _EPSILON // 2) * _EPSILON
            if self.rank(middle) > index:
                right = middle
            else:
                left = middle + _EPSILON
        return left

    def take(self, limit: int) -> BucketSelection:
        """截取集合中最早的若干个桶身份。

        Args: limit。
        """
        if limit <= 0 or not self.count:
            return BucketSelection((), self.interval)
        return self.between(self.first, self.at(min(limit, self.count) - 1))

    def tail(self, limit: int) -> BucketSelection:
        """截取集合中最晚的若干个桶身份。

        Args: limit。
        """
        if limit <= 0 or not self.count:
            return BucketSelection((), self.interval)
        return self.between(self.at(max(0, self.count - limit)), self.last)

    def without(self, other: BucketSelection) -> BucketSelection:
        """从当前集合中排除另一集合包含的桶身份。

        Args: other。
        """
        if self.interval != other.interval:
            raise ValueError("桶宽不一致")
        runs = self.runs
        for excluded in other.runs:
            runs = tuple(
                part
                for run in runs
                for part in _subtract_run(run, excluded, self.interval)
            )
        return BucketSelection(runs, self.interval)

    def iterate(self) -> Iterator[datetime]:
        """按升序逐个产出集合中的全部桶身份。"""
        pending = [(run.first, index) for index, run in enumerate(self.runs)]
        heapq.heapify(pending)
        while pending:
            identity, index = heapq.heappop(pending)
            yield identity
            following = identity + self.interval
            if following <= self.runs[index].last:
                heapq.heappush(pending, (following, index))

    def sequence(self) -> tuple[datetime, ...]:
        """将集合展开为升序桶身份元组。"""
        return tuple(self.iterate())


@dataclass(frozen=True)
class BucketGrid:
    """定义指定周期与业务时区下的桶身份网格。"""

    interval: timedelta
    timezone: str

    def __post_init__(self) -> None:
        """校验桶周期必须为正值。"""
        if self.interval <= timedelta(0):
            raise ValueError("桶宽必须为正")

    @property
    def zone(self) -> ZoneInfo:
        """获取网格对应的时区对象。"""
        return ZoneInfo(self.timezone)

    @_datetime_boundary
    def align(self, moment: datetime) -> datetime:
        """将指定时刻对齐到所属的墙钟桶身份。

        Args: moment。
        """
        local = to_utc(moment).astimezone(self.zone).replace(tzinfo=None)
        return _project(_label(self._index(local), self.interval), self.zone)

    def _index(self, local: datetime) -> int:
        """计算本地时间相对网格原点的序号。

        Args: local。
        """
        return (local - BUCKET_ORIGIN) // self.interval

    @_datetime_boundary
    def selection(self, first: datetime, last: datetime) -> BucketSelection:
        """获取身份闭区间内的全部可达桶集合。

        Args: first, last。
        """
        first, last = to_utc(first), to_utc(last)
        if last < first:
            return BucketSelection((), self.interval)
        return self._source_selection(first - _MARGIN, last + _MARGIN).between(
            first, last
        )

    def _source_selection(
        self, since: datetime, until: datetime
    ) -> BucketSelection:
        """获取与真实时间区间相交的全部可达桶集合。

        Args: since, until。
        """
        since, until = to_utc(since), to_utc(until)
        segments = _segments(since - _MARGIN, until + _MARGIN, self.zone)
        indexes = _reachable_indexes(segments, since, until, self.interval)
        runs = _identity_runs(indexes, segments, self.interval)
        return BucketSelection(_merge_runs(runs, self.interval), self.interval)

    @_datetime_boundary
    def identities_for_span(
        self, since: datetime, until: datetime
    ) -> BucketSelection:
        """获取与指定时间闭区间相交的桶身份集合。

        Args: since, until。
        """
        since, until = to_utc(since), to_utc(until)
        if until < since:
            raise ValueError("结束时刻不能早于开始时刻")
        return self._source_selection(since, until + _EPSILON)

    @_datetime_boundary
    def retained(
        self, selected: BucketSelection, raw_cutoff: datetime
    ) -> BucketSelection:
        """筛选出全部样本均位于保留期内的桶身份集合。

        Args: selected, raw_cutoff。
        """
        if not selected.count:
            return selected
        raw_cutoff = to_utc(raw_cutoff)
        eligible = selected.between(raw_cutoff, selected.last)
        partial = self._source_selection(raw_cutoff - _MARGIN, raw_cutoff)
        return eligible.without(partial)

    @_datetime_boundary
    def floor(self, key: datetime) -> datetime:
        """获取不晚于指定时刻的最后一个可达桶身份。

        Args: key。
        """
        key = to_utc(key)
        return self.selection(key - _MARGIN - self.interval, key).last

    @_datetime_boundary
    def ceil(self, key: datetime) -> datetime:
        """获取不早于指定时刻的第一个可达桶身份。

        Args: key。
        """
        key = to_utc(key)
        return self.selection(key, key + _MARGIN + self.interval).first

    @_datetime_boundary
    def resume(self, watermark: datetime) -> datetime:
        """将持久化水位映射到当前网格上的有效桶身份。

        Args: watermark。
        """
        watermark = to_utc(watermark)
        nearby = self.selection(watermark - _MARGIN, watermark + _MARGIN)
        if nearby.between(watermark, watermark).count:
            return watermark
        return self.floor(watermark)

    @_datetime_boundary
    def shift(self, identity: datetime, steps: int) -> datetime:
        """在可达桶身份序列中前后移动指定步数。

        Args: identity, steps。
        """
        identity = to_utc(identity)
        edge = identity + steps * self.interval
        margin = _MARGIN
        while True:
            selected = self.selection(
                min(identity, edge) - margin,
                max(identity, edge) + margin,
            )
            if not selected.between(identity, identity).count:
                raise ValueError("时刻不是可达桶身份")
            target = selected.rank(identity) - 1 + steps
            if 0 <= target < selected.count:
                return selected.at(target)
            margin *= 2

    def sequence(self, first: datetime, last: datetime) -> tuple[datetime, ...]:
        """返回身份闭区间内的升序可达桶序列。

        Args: first, last。
        """
        return self.selection(first, last).sequence()

    def count(self, first: datetime, last: datetime, ceiling: int) -> int:
        """统计身份闭区间内的可达桶数量并按上限截断。

        Args: first, last, ceiling。
        """
        return min(self.selection(first, last).count, ceiling + 1)

    @_datetime_boundary
    def last_closed(self, now: datetime) -> datetime:
        """获取给定时刻之前的最后一个已关闭桶身份。

        Args: now。
        """
        now = to_utc(now)
        first_open = self._source_selection(
            now, now + _MARGIN + self.interval
        ).first
        return self.shift(first_open, -1)

    @_datetime_boundary
    def describe(self, identity: datetime) -> BucketDescriptor:
        """获取指定桶身份对应的完整样本时间范围描述。

        Args: identity。
        """
        identity = to_utc(identity)
        segments = _segments(identity - _MARGIN, identity + _MARGIN, self.zone)
        return self._describe(identity, segments)

    def _describe(
        self, identity: datetime, segments: tuple[_OffsetSegment, ...]
    ) -> BucketDescriptor:
        """基于时区偏移分段构造指定桶身份的描述信息。

        Args: identity, segments。
        """
        identity = to_utc(identity)
        nominal_labels = {
            identity.replace(tzinfo=None) + segment.offset
            for segment in segments
        }
        parts = [
            part
            for local in nominal_labels
            if _label(self._index(local), self.interval) == local
            and _project(local, self.zone) == identity
            for part in _preimages(local, self.interval, segments)
        ]
        if not parts:
            raise ValueError("时刻不是可达桶身份")
        return BucketDescriptor(
            identity=identity,
            source_start=min(part[0] for part in parts),
            close_at=max(part[1] for part in parts),
        )

    @_datetime_boundary
    def bounds(self, starts: Sequence[datetime]) -> tuple[datetime, datetime]:
        """计算一批桶身份对应的样本时间包络边界。

        Args: starts。
        """
        if not starts:
            raise ValueError("桶集合为空")
        starts = tuple(to_utc(start) for start in starts)
        segments = _segments(
            min(starts) - _MARGIN, max(starts) + _MARGIN, self.zone
        )
        descriptors = tuple(self._describe(start, segments) for start in starts)
        return (
            min(item.source_start for item in descriptors),
            max(item.close_at for item in descriptors),
        )

    @_datetime_boundary
    def selection_bounds(
        self, selected: BucketSelection
    ) -> tuple[datetime, datetime]:
        """计算桶身份集合对应的真实样本时间包络边界。

        Args: selected。
        """
        if not selected.count:
            raise ValueError("桶集合为空")
        segments = _segments(
            selected.first - _MARGIN, selected.last + _MARGIN, self.zone
        )
        identities = {
            endpoint
            for run in selected.runs
            for endpoint in (run.first, run.last)
        }
        for segment in segments[1:]:
            for moment in (segment.since - _EPSILON, segment.since):
                identity = self.align(moment)
                if selected.between(identity, identity).count:
                    identities.add(identity)
        descriptors = tuple(
            self._describe(identity, segments) for identity in identities
        )
        return (
            min(item.source_start for item in descriptors),
            max(item.close_at for item in descriptors),
        )


def _project(local: datetime, zone: ZoneInfo) -> datetime:
    """将本地墙钟时刻映射为对应的 UTC 桶身份。

    Args: local, zone。
    """
    return max(
        local.replace(tzinfo=zone, fold=fold).astimezone(UTC) for fold in (0, 1)
    )


def _label(index: int, interval: timedelta) -> datetime:
    """根据网格序号计算对应的墙钟起点标签。

    Args: index, interval。
    """
    return BUCKET_ORIGIN + index * interval


def _reachable_indexes(
    segments: tuple[_OffsetSegment, ...],
    since: datetime,
    until: datetime,
    interval: timedelta,
) -> tuple[tuple[int, int], ...]:
    """计算指定时间区间覆盖的墙钟序号区间列表。

    Args: segments, since, until, interval。
    """
    found: list[tuple[int, int]] = []
    for segment in segments:
        left, right = max(since, segment.since), min(until, segment.until)
        if left >= right:
            continue
        local_left = left.replace(tzinfo=None) + segment.offset
        local_right = right.replace(tzinfo=None) + segment.offset
        first = (local_left - BUCKET_ORIGIN) // interval
        last = (local_right - _EPSILON - BUCKET_ORIGIN) // interval
        found.append((first, last))
    merged: list[tuple[int, int]] = []
    for first, last in sorted(found):
        if merged and first <= merged[-1][1] + 1:
            merged[-1] = (merged[-1][0], max(last, merged[-1][1]))
        else:
            merged.append((first, last))
    return tuple(merged)


def _identity_runs(
    indexes: tuple[tuple[int, int], ...],
    segments: tuple[_OffsetSegment, ...],
    interval: timedelta,
) -> tuple[_IdentityRun, ...]:
    """将序号区间按时区偏移段投影为桶身份区间。

    Args: indexes, segments, interval。
    """
    found: list[_IdentityRun] = []
    for index, segment in enumerate(segments):
        local_left = segment.since.replace(tzinfo=None) + segment.offset
        following = segments[index + 1] if index + 1 < len(segments) else None
        local_right = (
            following.since.replace(tzinfo=None) + following.offset
            if following is not None
            else segment.until.replace(tzinfo=None) + segment.offset
        )
        lower = -((BUCKET_ORIGIN - local_left) // interval)
        upper = -((BUCKET_ORIGIN - local_right) // interval) - 1
        for first, last in indexes:
            begin, end = max(first, lower), min(last, upper)
            if begin <= end:
                found.append(
                    _IdentityRun(
                        (_label(begin, interval) - segment.offset).replace(
                            tzinfo=UTC
                        ),
                        (_label(end, interval) - segment.offset).replace(
                            tzinfo=UTC
                        ),
                    )
                )
    return tuple(found)


def _merge_runs(
    runs: tuple[_IdentityRun, ...], interval: timedelta
) -> tuple[_IdentityRun, ...]:
    """合并同周期相位的相邻或重叠桶身份区间。

    Args: runs, interval。
    """
    phases: dict[timedelta, list[_IdentityRun]] = {}
    for run in runs:
        phase = (run.first - _UTC_ORIGIN) % interval
        phases.setdefault(phase, []).append(run)
    found: list[_IdentityRun] = []
    for group in phases.values():
        merged: list[_IdentityRun] = []
        for run in sorted(group, key=lambda item: item.first):
            if merged and run.first <= merged[-1].last + interval:
                merged[-1] = _IdentityRun(
                    merged[-1].first, max(merged[-1].last, run.last)
                )
            else:
                merged.append(run)
        found.extend(merged)
    return tuple(sorted(found, key=lambda item: item.first))


def _clip_run(
    run: _IdentityRun,
    first: datetime,
    last: datetime,
    interval: timedelta,
) -> _IdentityRun | None:
    """按身份闭区间裁剪单个桶身份区间段。

    Args: run, first, last, interval。
    """
    lower = max(0, -((run.first - first) // interval))
    upper = min(
        (run.last - run.first) // interval, (last - run.first) // interval
    )
    if lower > upper:
        return None
    return _IdentityRun(
        run.first + lower * interval, run.first + upper * interval
    )


def _preimages(
    local: datetime,
    interval: timedelta,
    segments: tuple[_OffsetSegment, ...],
) -> tuple[tuple[datetime, datetime], ...]:
    """计算墙钟桶标签在各时区偏移段上的时间原像交集。

    Args: local, interval, segments。
    """
    found: list[tuple[datetime, datetime]] = []
    for segment in segments:
        first = (local - segment.offset).replace(tzinfo=UTC)
        last = (local + interval - segment.offset).replace(tzinfo=UTC)
        since, until = max(first, segment.since), min(last, segment.until)
        if since < until:
            found.append((since, until))
    return tuple(found)


def _subtract_run(
    run: _IdentityRun, excluded: _IdentityRun, interval: timedelta
) -> tuple[_IdentityRun, ...]:
    """从桶身份区间段中减去另一同相位区间段。

    Args: run, excluded, interval。
    """
    if (run.first - excluded.first) % interval:
        return (run,)
    first, last = max(run.first, excluded.first), min(run.last, excluded.last)
    if first > last:
        return (run,)
    found: list[_IdentityRun] = []
    if run.first < first:
        found.append(_IdentityRun(run.first, first - interval))
    if last < run.last:
        found.append(_IdentityRun(last + interval, run.last))
    return tuple(found)
