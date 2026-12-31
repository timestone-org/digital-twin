"""提供统一的 UTC 时间获取、归一与 RFC3339 字符串序列化函数。"""

from collections.abc import Callable
from datetime import UTC, datetime

Clock = Callable[[], datetime]


def utcnow() -> datetime:
    """返回当前带时区的 UTC 时刻。"""
    return datetime.now(UTC)


def to_utc(value: datetime) -> datetime:
    """将时间对象归一化为带时区的 UTC 时刻。

    Args: value（无时区时视为 UTC）。
    """
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def format_rfc3339(value: datetime) -> str:
    """将时间对象格式化为 UTC RFC3339 毫秒精度字符串。

    Args: value。
    """
    normalized = to_utc(value)
    millis = normalized.microsecond // 1000
    return f"{normalized:%Y-%m-%dT%H:%M:%S}" f".{millis:03d}Z"
