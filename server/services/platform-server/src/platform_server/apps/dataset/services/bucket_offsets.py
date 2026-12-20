"""提供日期边界保护与时区偏移分段查询能力。"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import wraps
from zoneinfo import ZoneInfo

from lib.utils.timeutils import to_utc

_EPSILON = timedelta(microseconds=1)  # 最小时间精度
_PROBE = timedelta(hours=12)  # 时区跳变探测步长


@dataclass(frozen=True)
class OffsetSegment:
    """表示使用同一当地时区偏移的连续时间段。"""

    since: datetime
    until: datetime
    offset: timedelta


def datetime_boundary[**P, R](function: Callable[P, R]) -> Callable[P, R]:
    """装饰函数并将日期溢出错误转换为校验错误。

    Args: function。
    """

    @wraps(function)
    def checked(*args: P.args, **kwargs: P.kwargs) -> R:
        """执行被包装函数并转换日期溢出异常。

        Args: args, kwargs。
        """
        try:
            return function(*args, **kwargs)
        except OverflowError as exc:
            raise ValueError("日期边界无法表示完整桶区间") from exc

    return checked


def offset_segments(
    since: datetime, until: datetime, zone: ZoneInfo
) -> tuple[OffsetSegment, ...]:
    """按时区偏移变化拆分指定时间区间。

    Args: since, until, zone。
    """
    since, until = to_utc(since), to_utc(until)
    found: list[OffsetSegment] = []
    cursor, begin, offset = since, since, _offset(since, zone)
    while cursor < until:
        probe = min(cursor + _PROBE, until)
        following = _offset(probe, zone)
        if following != offset:
            edge = _transition(cursor, probe, zone)
            found.append(OffsetSegment(begin, edge, offset))
            begin, offset = edge, following
        cursor = probe
    if begin < until:
        found.append(OffsetSegment(begin, until, offset))
    return tuple(found)


def _offset(moment: datetime, zone: ZoneInfo) -> timedelta:
    """计算指定时刻在目标时区下的偏移量。

    Args: moment, zone。
    """
    offset = moment.astimezone(zone).utcoffset()
    if offset is None:
        raise ValueError("时区没有 UTC 偏移")
    return offset


def _transition(left: datetime, right: datetime, zone: ZoneInfo) -> datetime:
    """定位偏移变化两端之间的跳变右开界。

    Args: left, right, zone。
    """
    before = _offset(left, zone)
    while right - left > _EPSILON:
        middle = left + ((right - left) // _EPSILON // 2) * _EPSILON
        if _offset(middle, zone) == before:
            left = middle
        else:
            right = middle
    return right
