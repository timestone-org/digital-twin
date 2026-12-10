"""分钟窗口的截止、覆盖、趋势与同站气象去重。"""

import math
from datetime import UTC, datetime, timedelta

from platform_server.apps.hvac.services.ac_source_reader import SourceRow
from platform_server.apps.hvac.services.ac_startup_windows import summarize

AT = datetime(2026, 1, 1, tzinfo=UTC)


def sample(age: float, temperature: float, outdoor: float = 0) -> SourceRow:
    return SourceRow(
        AT - timedelta(minutes=age),
        {"workshop_temp_avg": temperature, "outdoor_temp": outdoor},
    )


def test_windows_use_only_complete_room_minutes_and_latest_bucket_row() -> None:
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
