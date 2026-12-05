"""停机趋势只用可同步重建的关机前读数。"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal


from lib.errors import DependencyUnavailable
from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_shutdown_trend import (
    read_live_trend,
    shutdown_trend,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    Frame,
)
from unit.source_fakes import FakeAcSource

START = datetime(2026, 6, 30, 23, 57, tzinfo=UTC)
A = RoomUnit("K01", {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))})
B = RoomUnit("K02", {})
GROUP = frozenset({"K01"})


def _frame(offset: int) -> Frame:
    return Frame(
        START + timedelta(minutes=offset),
        GROUP,
        True,
        True,
        {
            "K01": {
                METRIC_FAN_FREQUENCY: 30,
                METRIC_WORKSHOP_TEMP: 20 + 0.4 * offset,
                METRIC_WORKSHOP_HUMIDITY: 50 - 0.8 * offset,
            },
            "K02": {
                METRIC_FAN_FREQUENCY: 0,
                METRIC_WORKSHOP_TEMP: 20 - 0.2 * offset,
                METRIC_WORKSHOP_HUMIDITY: 50 + 0.4 * offset,
            },
        },
    )


def test_complete_room_trend_includes_offline_peer_and_rejects_gaps() -> None:
    window = [_frame(i) for i in range(6)]
    assert shutdown_trend(window, [A, B], GROUP) == (0.1, -0.2)
    assert shutdown_trend(window, [A, B], frozenset()) is None
    assert shutdown_trend(window[:-1], [A, B], GROUP) is None
    assert (
        shutdown_trend([*window[:4], *window[5:], _frame(7)], [A, B], GROUP)
        is None
    )
    for invalid in (
        replace(window[2], is_valid=False),
        replace(window[2], running=frozenset({"K01", "K02"})),
        replace(window[2], readings={"K01": window[2].readings["K01"]}),
        replace(
            window[2],
            readings={
                **window[2].readings,
                "K02": {
                    **window[2].readings["K02"],
                    METRIC_WORKSHOP_HUMIDITY: None,
                },
            },
        ),
    ):
        assert (
            shutdown_trend([*window[:2], invalid, *window[3:]], [A, B], GROUP)
            is None
        )
    seasonal = replace(A, winter_period=WinterPeriod("07-01", "07-31"))
    assert shutdown_trend(window, [seasonal, B], GROUP, timezone="UTC") is None


async def test_live_window_ends_at_first_sample_and_checks_the_endpoint() -> (
    None
):
    backend = FakeAcSource()
    reader = AcSourceReader(source=backend, timezone="UTC")
    config = RoomConfiguration(
        (BoundUnit(A, "AC1"),), ("K01",), "UTC", "", ExtractionRules()
    )
    frames = [_frame(i) for i in range(6)]
    end = frames[-1]
    conditions = StartConditions(
        end.ts, ("K01",), None, {"K01": end.readings["K01"]}
    )
    backend.samples = [
        {"CT": f.ts.replace(tzinfo=None), **f.readings["K01"]} for f in frames
    ]
    assert await read_live_trend(reader, config, conditions, end.ts) == (
        0.4,
        -0.8,
    )
    sql, params = backend.queries[0]
    assert "<= :range_end" in sql
    assert params["range_end"] == end.ts.replace(tzinfo=None)
    backend.samples[-1][METRIC_WORKSHOP_TEMP] = 26
    assert await read_live_trend(reader, config, conditions, end.ts) is None
    backend.samples[-1]["CT"] = end.ts.replace(tzinfo=None) + timedelta(
        minutes=1
    )
    assert await read_live_trend(reader, config, conditions, end.ts) is None
    backend.samples.pop()
    assert await read_live_trend(reader, config, conditions, end.ts) is None
    backend.failure = DependencyUnavailable("offline")
    assert await read_live_trend(reader, config, conditions, end.ts) is None
