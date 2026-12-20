"""报告期的业务日历、半开边界和最新锚点。"""

from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest

from platform_server.apps.report.services.period import (
    WindowOptions,
    bounds,
    parse_period,
    resolve_window,
)


def test_month_bounds_use_business_timezone():
    """验证月度报告期边界按业务时区换算为 UTC 半开区间。"""
    start, end = bounds("2024-02", "month", ZoneInfo("Asia/Shanghai"))
    assert start.astimezone(UTC).isoformat() == "2024-01-31T16:00:00+00:00"
    assert end.astimezone(UTC).isoformat() == "2024-02-29T16:00:00+00:00"


def test_previous_month_is_calendar_month():
    """验证负偏移一个月按自然月计算完整边界。"""
    start, end = resolve_window(
        "2024-03", "month", UTC, WindowOptions(offset=-1)
    )
    assert (start.day, start.month, end.month) == (1, 2, 3)
    assert (end - start).days == 29


def test_latest_never_moves_report_into_future():
    """验证最新时间晚于报告期时不会将查询窗口推向未来。"""
    start, end = resolve_window(
        "2026-06",
        "month",
        UTC,
        WindowOptions(latest=datetime(2026, 12, 1, tzinfo=UTC)),
    )
    assert start == datetime(2026, 6, 1, tzinfo=UTC)
    assert end == datetime(2026, 7, 1, tzinfo=UTC)


def test_latest_includes_its_own_row():
    """验证最新锚点窗口右边界包含最新数据行所在时刻。"""
    start, end = resolve_window(
        "2026-06",
        "month",
        UTC,
        WindowOptions(latest=datetime(2026, 4, 12, tzinfo=UTC)),
    )
    assert start == datetime(2026, 4, 1, tzinfo=UTC)
    assert end == datetime(2026, 4, 12, 0, 0, 0, 1, tzinfo=UTC)


@pytest.mark.parametrize("period", ["2026-13", "0000-01", "2026-02x"])
def test_invalid_month_is_rejected(period):
    """验证非法月份字符串在解析时抛出异常。

    Args: period。
    """
    with pytest.raises(ValueError, match=r"."):
        parse_period(period, "month")


def test_daylight_saving_day_has_real_elapsed_duration():
    """验证夏令时切换日的单日窗口按真实经过时长计算。"""
    start, end = bounds("2026-03-08", "day", ZoneInfo("America/New_York"))
    assert (
        end.astimezone(UTC) - start.astimezone(UTC)
    ).total_seconds() == 23 * 3600
