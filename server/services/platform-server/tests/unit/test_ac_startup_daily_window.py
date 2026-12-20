"""每日增量时间窗口与业务日期换算纯函数单元测试。"""

from datetime import UTC, date, datetime, timedelta

from platform_server.apps.hvac.services.ac_startup_daily import (
    day_bounds,
    format_business_date,
    local_today,
    parse_business_date,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_shards import daily_range

RULES = ExtractionRules()  # 单测默认抽取规则
SHANGHAI = "Asia/Shanghai"  # 单测业务时区
DAY = date(2026, 8, 12)  # 单测固定业务日期


def test_a_business_day_is_cut_in_the_business_timezone() -> None:
    """验证业务日边界按业务时区切分。"""
    bounds = day_bounds(DAY, SHANGHAI)
    assert bounds.start == datetime(2026, 8, 11, 16, tzinfo=UTC)
    assert bounds.end == datetime(2026, 8, 12, 16, tzinfo=UTC)


def test_the_write_window_starts_one_compliance_cap_early() -> None:
    """验证归属区间左端相对当日零点提前一个达标上限。"""
    bounds = day_bounds(DAY, SHANGHAI)
    window = daily_range(bounds.start, bounds.end, rules=RULES)
    assert window.write_start == bounds.start - timedelta(
        minutes=RULES.compliance_cap_minutes
    )
    assert window.write_end == bounds.end


def test_the_read_window_overhangs_on_both_sides() -> None:
    """验证读取窗口在归属区间两侧各按规则要求外扩。"""
    bounds = day_bounds(DAY, SHANGHAI)
    window = daily_range(bounds.start, bounds.end, rules=RULES)
    lookback = max(RULES.cold_off_minutes, RULES.idle_lookback_minutes)
    assert window.read_start == window.write_start - timedelta(minutes=lookback)
    assert window.read_end == window.write_end + timedelta(
        minutes=RULES.compliance_cap_minutes
    )


def test_two_consecutive_days_overlap_exactly_by_one_cap() -> None:
    """验证相邻两日归属区间精确重叠一个达标上限。"""
    first = day_bounds(DAY, SHANGHAI)
    second = day_bounds(DAY + timedelta(days=1), SHANGHAI)
    earlier = daily_range(first.start, first.end, rules=RULES)
    later = daily_range(second.start, second.end, rules=RULES)
    overlap = earlier.write_end - later.write_start
    assert overlap == timedelta(minutes=RULES.compliance_cap_minutes)


def test_the_window_owns_its_left_edge_and_not_its_right() -> None:
    """验证归属区间采用左闭右开边界判定。"""
    bounds = day_bounds(DAY, SHANGHAI)
    window = daily_range(bounds.start, bounds.end, rules=RULES)
    assert window.owns(window.write_start) is True
    assert window.owns(window.write_end) is False


def test_a_business_date_survives_a_round_trip() -> None:
    """验证业务日期格式化与解析往返一致。"""
    assert parse_business_date(format_business_date(DAY)) == DAY


def test_an_unreadable_business_date_is_none_not_an_exception() -> None:
    """验证非法业务日期字符串解析返回空值而非抛异常。"""
    assert parse_business_date("2026-13-40") is None
    assert parse_business_date("") is None


def test_the_local_day_follows_the_business_timezone() -> None:
    """验证当前业务日期按业务时区计算。"""
    at = datetime(2026, 8, 11, 16, 30, tzinfo=UTC)
    assert local_today(SHANGHAI, now=at) == DAY
