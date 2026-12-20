"""验证分钟窗口汇总的截止、覆盖、趋势与气象去重契约。"""

import math
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from platform_server.apps.hvac.services.ac_source_reader import SourceRow
from platform_server.apps.hvac.services.ac_startup_windows import summarize

AT = datetime(2026, 1, 1, tzinfo=UTC)  # 基准采样时刻


def sample(age: float, temperature: float, outdoor: float = 0) -> SourceRow:
    """构造指定距今分钟数的采样行。Args: age, temperature, outdoor。"""
    return SourceRow(
        AT - timedelta(minutes=age),
        {"workshop_temp_avg": temperature, "outdoor_temp": outdoor},
    )


def test_windows_use_only_complete_room_minutes_and_latest_bucket_row() -> None:
    """验证窗口仅汇总完整分钟并取同分钟最新记录。"""
    first = [sample(30, 16), sample(5, 17), sample(1, 18), sample(0.5, 21)]
    second = [sample(31, 15), sample(5, 19), sample(0.5, 23), sample(0, 90)]
    got = summarize(AT, [first, second])
    assert got["pre_5m_workshop_temp_avg_count"] == 2
    assert got["pre_5m_workshop_temp_avg_mean"] == 20
    assert got["pre_5m_workshop_temp_avg_slope"] == 1
    assert got["pre_5m_workshop_temp_avg_range"] == 4
    assert got["pre_30m_outdoor_temp_count"] == 3
    assert got["pre_15m_outdoor_temp_count"] == 2
    assert got["pre_30m_outdoor_temp_mean"] == 0
    assert got["pre_15m_outdoor_humidity_count"] == 0
    assert math.isnan(got["pre_15m_outdoor_humidity_mean"])


def test_windows_accept_decimal_values_and_ignore_booleans() -> None:
    """验证窗口特征接受十进制数值并忽略布尔值。"""
    decimal_rows = [
        SourceRow(
            AT - timedelta(minutes=2),
            {
                "workshop_temp_avg": Decimal("22.50"),
                "workshop_humidity_avg": Decimal("50.00"),
                "outdoor_temp": Decimal("18.50"),
            },
        ),
        SourceRow(
            AT - timedelta(minutes=1),
            {
                "workshop_temp_avg": True,
                "workshop_humidity_avg": False,
                "outdoor_temp": True,
            },
        ),
        SourceRow(
            AT - timedelta(minutes=3),
            {
                "workshop_temp_avg": Decimal("0.00"),
                "workshop_humidity_avg": Decimal("45.00"),
            },
        ),
    ]
    got = summarize(AT, [decimal_rows])
    assert got["pre_5m_workshop_temp_avg_count"] == 1
    assert got["pre_5m_workshop_temp_avg_mean"] == 22.5
    assert got["pre_5m_workshop_humidity_avg_count"] == 1
    assert got["pre_5m_workshop_humidity_avg_mean"] == 50.0
    assert got["pre_5m_outdoor_temp_count"] == 1
    assert got["pre_5m_outdoor_temp_mean"] == 18.5
