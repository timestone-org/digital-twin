"""提供可手动推进的固定时钟测试替身。"""

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta


@dataclass
class FrozenClock:
    """保存固定时刻并支持按需推进的测试时钟。"""

    current: datetime = field(
        default_factory=lambda: datetime(2026, 1, 1, tzinfo=UTC)
    )

    def __call__(self) -> datetime:
        """返回当前固定时刻。"""
        return self.current

    def advance(self, seconds: float) -> datetime:
        """将当前时刻向前推进指定秒数并返回新时刻。

        Args: seconds。
        """
        self.current += timedelta(seconds=seconds)
        return self.current
