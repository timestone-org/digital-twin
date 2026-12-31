"""提供可注入的统一 UTC 毫秒级时钟契约与默认实现。"""

from collections.abc import Callable

from lib.utils.timeutils import utcnow

Clock = Callable[[], int]  # 当前 UTC 毫秒时间戳回调


def utc_now_ms() -> int:
    """返回当前 UTC 时刻的毫秒时间戳。"""
    return int(utcnow().timestamp() * 1000)
