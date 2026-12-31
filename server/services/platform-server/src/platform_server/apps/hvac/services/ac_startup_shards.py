"""开机抽取分片划分与时间窗计算工具，口径见 docs/AC_STARTUP_DESIGN.md §5。"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules

MONTH_FORMAT = "%Y-%m"  # 分片月份键格式
_MONTHS_IN_YEAR = 12  # 一年的月份数


@dataclass(frozen=True)
class ExtractRange:
    """单次抽取的归属写入区间与数据读取区间。"""

    write_start: datetime
    write_end: datetime
    read_start: datetime
    read_end: datetime

    def owns(self, started_at: datetime) -> bool:
        """判断开机时刻是否落入本次写入归属区间。Args: started_at。"""
        return self.write_start <= started_at < self.write_end


@dataclass(frozen=True)
class ShardRange(ExtractRange):
    """单个月份分片的归属区间、读取区间与月份键。"""

    month: str


def month_start(month: str) -> datetime:
    """返回月份键对应的月初 UTC 时刻。Args: month。"""
    return datetime.strptime(month, MONTH_FORMAT).replace(tzinfo=UTC)


def next_month_start(moment: datetime) -> datetime:
    """返回指定时刻次月的月初时刻。Args: moment。"""
    if moment.month == _MONTHS_IN_YEAR:
        return moment.replace(year=moment.year + 1, month=1)
    return moment.replace(month=moment.month + 1)


def plan_months(window_start: datetime, window_end: datetime) -> list[str]:
    """列出区间覆盖的全部月份键。Args: window_start, window_end。"""
    if window_end <= window_start:
        return []
    months: list[str] = []
    cursor = window_start.astimezone(UTC).replace(
        day=1, hour=0, minute=0, second=0, microsecond=0
    )
    while cursor < window_end:
        months.append(cursor.strftime(MONTH_FORMAT))
        cursor = next_month_start(cursor)
    return months


def shard_range(
    month: str,
    *,
    window_start: datetime,
    window_end: datetime,
    rules: ExtractionRules,
) -> ShardRange:
    """计算指定月份分片的归属区间与读取区间。

    Args: month, window_start, window_end, rules。
    """
    start = month_start(month)
    write_start = max(start, window_start)
    write_end = min(next_month_start(start), window_end)
    lookback = max(rules.cold_off_minutes, rules.idle_lookback_minutes)
    return ShardRange(
        month=month,
        write_start=write_start,
        write_end=write_end,
        read_start=write_start - timedelta(minutes=lookback),
        read_end=write_end + timedelta(minutes=rules.compliance_cap_minutes),
    )


def daily_range(
    day_start: datetime, day_end: datetime, *, rules: ExtractionRules
) -> ExtractRange:
    """计算单日增量抽取的归属区间与读取区间。

    Args: day_start, day_end, rules。
    """
    lookback = max(rules.cold_off_minutes, rules.idle_lookback_minutes)
    write_start = day_start - timedelta(minutes=rules.compliance_cap_minutes)
    return ExtractRange(
        write_start=write_start,
        write_end=day_end,
        read_start=write_start - timedelta(minutes=lookback),
        read_end=day_end + timedelta(minutes=rules.compliance_cap_minutes),
    )
