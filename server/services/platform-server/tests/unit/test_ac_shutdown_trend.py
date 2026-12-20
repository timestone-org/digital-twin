"""停机趋势只用可同步重建的关机前读数。"""

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock, create_autospec

import pytest

from lib.errors import DependencyUnavailable
from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.schemas import (
    LiveReadingsOut,
    LiveReadingValuesOut,
    LiveUnitReadingOut,
)
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.services import ac_shutdown_loss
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
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)
from unit.source_fakes import FakeAcSource

START = datetime(2026, 6, 30, 23, 57, tzinfo=UTC)  # 单测窗口起始时刻
A = RoomUnit(  # 单测受控机组配置
    "K01", {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))}
)
B = RoomUnit("K02", {})  # 单测同房辅助机组配置
GROUP = frozenset({"K01"})  # 单测运行机组组合


def _frame(offset: int) -> Frame:
    """构造相对起始时刻偏移指定分钟的测试帧。

    Args: offset。
    """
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
    """验证完整房间趋势计入离线机组并拒绝缺口、无效帧与跨季数据。"""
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
    """验证实时趋势窗口以首样本封口并校验端点与连续性。"""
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
    backend.samples = [
        {"CT": f.ts.replace(tzinfo=None), **f.readings["K01"]}
        for f in [frames[0], frames[0], *frames[2:]]
    ]
    assert await read_live_trend(reader, config, conditions, end.ts) is None
    backend.failure = DependencyUnavailable("offline")
    assert await read_live_trend(reader, config, conditions, end.ts) is None


def _live_case() -> (
    tuple[AcSourceReader, RoomConfiguration, FrozenRegression, LiveReadingsOut]
):
    """构造实时预测用例所需的读取器、配置、模型版本与快照。"""
    anchor = START + timedelta(minutes=5)
    reader = AcSourceReader(source=FakeAcSource(), timezone="UTC")
    config = RoomConfiguration(
        (BoundUnit(A, "AC1"),), ("K01",), "UTC", "", ExtractionRules()
    )
    source = {
        "room_id": str(uuid.uuid4()),
        "kind": "hvac_shutdown_loss",
        "serial": None,
        "feature_version": 1,
        "configuration_fingerprint": "current",
    }
    version = FrozenRegression(
        uuid.uuid4(),
        "test",
        1,
        "loss_minutes",
        ("mean_temp",),
        {"hvac_source": source},
        None,
        uuid.uuid4(),
        None,
        None,
        anchor,
        uuid.uuid4(),
    )
    values = LiveReadingValuesOut(
        workshop_temp_avg=24,
        workshop_humidity_avg=55,
        fresh_air_temp=None,
        fresh_air_humidity=None,
        chilled_water_supply_temp=None,
    )
    measurement = LiveUnitReadingOut(
        serial=A.serial, sampled_at=anchor, is_running=True, readings=values
    )
    live = LiveReadingsOut(
        as_of=anchor, lookback_minutes=15, units=[measurement]
    )
    return reader, config, version, live


async def test_publication_requires_a_version_and_complete_live_group(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证实时预测发布要求已绑定版本且实时机组组合完整有效。

    Args: monkeypatch。
    """
    reader, config, version, live = _live_case()
    measurement = live.units[0]
    anchor = live.as_of
    inference = create_autospec(WorkflowInference, instance=True)
    inference.estimate.return_value = 8.5
    load = AsyncMock(
        return_value=WorkflowTargets(
            config, {("hvac_shutdown_loss", ()): version}
        )
    )
    monkeypatch.setattr(ac_shutdown_loss, "load_targets", load)
    sessions = MagicMock()

    async def estimate(snapshot: LiveReadingsOut) -> float | None:
        """按给定快照调用实时停机失标预测。

        Args: snapshot。
        """
        return await ac_shutdown_loss.predict_live(
            sessions, uuid.uuid4(), snapshot, reader=reader, inference=inference
        )

    assert await estimate(live) == 8.5
    inference.estimate.return_value = -2
    assert await estimate(live) is None
    unconfigured = replace(
        config, units=(BoundUnit(replace(A, bands={}), "AC1"),)
    )
    load.return_value = WorkflowTargets(
        unconfigured, {("hvac_shutdown_loss", ()): version}
    )
    assert await estimate(live) is None
    load.return_value = WorkflowTargets(config, {})
    assert await estimate(live) is None
    load.return_value = None
    assert await estimate(live) is None
    load.reset_mock()
    assert await estimate(live.model_copy(update={"units": []})) is None
    expired = live.model_copy(update={"as_of": anchor + timedelta(minutes=16)})
    stopped = measurement.model_copy(update={"is_running": False})
    assert await estimate(expired) is None
    assert await estimate(live.model_copy(update={"units": [stopped]})) is None
    load.assert_not_awaited()


async def test_live_trend_stops_at_a_changed_shutdown_threshold() -> None:
    """验证实时趋势遇到达标阈值变化时停止并返回空值。"""
    end = datetime(2026, 6, 30, 23, 59, tzinfo=UTC)
    seasonal = replace(A, winter_period=WinterPeriod("07-01", "07-31"))
    config = RoomConfiguration(
        (BoundUnit(seasonal, "AC1"),), ("K01",), "UTC", "", ExtractionRules()
    )
    source = FakeAcSource()
    for offset in range(-5, 1):
        source.samples.append(
            {
                "CT": end.replace(tzinfo=None) + timedelta(minutes=offset),
                METRIC_WORKSHOP_TEMP: 22.0,
                METRIC_WORKSHOP_HUMIDITY: 50.0,
                METRIC_FAN_FREQUENCY: 30,
            }
        )
    conditions = StartConditions(
        end + timedelta(minutes=1),
        ("K01",),
        None,
        {"K01": {METRIC_WORKSHOP_TEMP: 22.0, METRIC_WORKSHOP_HUMIDITY: 50.0}},
    )
    assert (
        await read_live_trend(
            AcSourceReader(source=source, timezone="UTC"),
            config,
            conditions,
            end,
        )
        is None
    )


async def test_already_outside_with_bound_version_reports_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证已绑定版本且当前已越界时报告零分钟，未绑定时返回空值。

    Args: monkeypatch。
    """
    reader, config, version, live = _live_case()
    live.units[0].readings.workshop_temp_avg = 27
    inference = create_autospec(WorkflowInference, instance=True)
    inference.estimate.return_value = 8.5
    load = AsyncMock(
        return_value=WorkflowTargets(
            config, {("hvac_shutdown_loss", ()): version}
        )
    )
    monkeypatch.setattr(ac_shutdown_loss, "load_targets", load)
    assert (
        await ac_shutdown_loss.predict_live(
            MagicMock(), uuid.uuid4(), live, reader=reader, inference=inference
        )
        == 0
    )
    load.return_value = WorkflowTargets(config, {})
    assert (
        await ac_shutdown_loss.predict_live(
            MagicMock(), uuid.uuid4(), live, reader=reader, inference=inference
        )
        is None
    )
