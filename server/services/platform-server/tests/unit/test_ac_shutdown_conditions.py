"""同一份停机前实测在提前关机、首次失标试算与发布中的处理。"""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock, create_autospec

import pytest
from integration.legacy_hvac import shutdown_workflow as ac_workflow_shutdown
from integration.legacy_hvac.shutdown_analysis import (
    ShutdownAnalysis,
    ShutdownQuery,
)

from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.schemas import (
    LiveReadingsOut,
    LiveReadingValuesOut,
    LiveUnitReadingOut,
)
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    ShutdownLossPredictIn,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_loss,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)
from unit.source_fakes import FakeAcSource

AT = datetime(2026, 8, 6, 14, tzinfo=UTC)  # 单测当前参考时刻
TARGET_AT = AT + timedelta(hours=1)  # 单测计划停机时刻
HISTORICAL_ADVICE = ShutdownAnalysis(  # 单测历史回退建议
    "recommended", 10, 12, 10, TARGET_AT - timedelta(minutes=10)
)


def _unit(
    serial: str,
    *,
    age: int = 1,
    is_running: bool | None = True,
    temperature: float | None = 24,
    humidity: float | None = 55,
) -> LiveUnitReadingOut:
    """构造单台机组的实时读数测试对象。

    Args: serial, age, is_running, temperature, humidity。
    """
    return LiveUnitReadingOut(
        serial=serial,
        sampled_at=AT - timedelta(minutes=age),
        is_running=is_running,
        readings=LiveReadingValuesOut(
            workshop_temp_avg=temperature,
            workshop_humidity_avg=humidity,
            fresh_air_temp=None,
            fresh_air_humidity=None,
            chilled_water_supply_temp=None,
        ),
    )


def _live(
    units: list[LiveUnitReadingOut], monkeypatch: pytest.MonkeyPatch
) -> LiveReadingsOut:
    """构造实时读数快照并注入到被测模块。

    Args: units, monkeypatch。
    """
    live = LiveReadingsOut(as_of=AT, lookback_minutes=15, units=units)
    for module in (ac_workflow_shutdown, ac_shutdown_loss):
        monkeypatch.setattr(module, "fetch_live", AsyncMock(return_value=live))
    return live


@pytest.fixture
def inference(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    """提供注入好目标配置与回退建议的推理桩 fixture。

    Args: monkeypatch。
    """
    serials = ("K01", "K02")
    bands = {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(26))}
    room = RoomConfiguration(
        tuple(BoundUnit(RoomUnit(serial, bands), serial) for serial in serials),
        serials,
        "UTC",
        "",
        ExtractionRules(),
    )
    version = MagicMock(spec=FrozenRegression, id=uuid.uuid4())
    targets = WorkflowTargets(
        room,
        {("hvac_shutdown", ()): version, ("hvac_shutdown_loss", ()): version},
    )
    for module in (ac_workflow_shutdown, ac_shutdown_loss):
        monkeypatch.setattr(
            module, "load_targets", AsyncMock(return_value=targets)
        )
    monkeypatch.setattr(ac_shutdown_loss, "utcnow", lambda: AT)
    monkeypatch.setattr(
        ac_workflow_shutdown,
        "for_model",
        AsyncMock(return_value=HISTORICAL_ADVICE),
    )
    estimator = create_autospec(WorkflowInference, instance=True)
    estimator.estimate.return_value = 6.0
    monkeypatch.setattr(
        ac_shutdown_loss,
        "shutdown_trial_targets",
        AsyncMock(return_value=targets),
    )
    return estimator


async def test_advice_uses_planned_stop_and_reads_the_stopped_peer(
    inference: MagicMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证提前关机建议使用计划停机时刻并读取已停同房机组读数。

    Args: inference, monkeypatch。
    """
    units = [_unit("K02", age=15, is_running=False), _unit("K01", age=15)]
    _live(units, monkeypatch)
    reader = AcSourceReader(source=FakeAcSource(), timezone="UTC")
    advice = await ac_workflow_shutdown.analyze(
        MagicMock(),
        reader,
        uuid.uuid4(),
        ShutdownQuery(TARGET_AT, 7, 2),
        inference,
    )
    inference.estimate.assert_awaited_once()
    conditions = inference.estimate.await_args.args[2]
    assert conditions.started_at == TARGET_AT - timedelta(minutes=10)
    assert conditions.running_set == ("K01",)
    assert conditions.readings["K02"] == units[0].readings.model_dump()
    assert advice.advance_minutes == 4


@pytest.mark.parametrize(
    "units",
    [
        pytest.param([_unit("K01", age=14), _unit("K02")], id="skew"),
        pytest.param(
            [_unit("K01", age=16), _unit("K02", age=16)], id="expired"
        ),
        pytest.param([_unit("K01", age=-1), _unit("K02", age=-1)], id="future"),
        pytest.param(
            [_unit("K01"), _unit("K02", temperature=None)], id="no-temperature"
        ),
        pytest.param(
            [_unit("K01"), _unit("K02", is_running=False, humidity=101)],
            id="invalid-humidity",
        ),
        pytest.param(
            [_unit("K01"), _unit("K02", is_running=None)], id="unknown-running"
        ),
        pytest.param([_unit("K01")], id="missing-unit"),
        pytest.param([_unit("K01"), _unit("other")], id="wrong-room"),
        pytest.param(
            [_unit("K01"), _unit("K02"), _unit("other", is_running=False)],
            id="extra-unit",
        ),
        pytest.param(
            [_unit("K01"), _unit("K02"), _unit("K02")], id="duplicate"
        ),
    ],
)
async def test_unconfirmed_room_skips_workflows_and_history_fallback(
    units: list[LiveUnitReadingOut],
    inference: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证房间状态未确认时跳过工作流推理并回退历史建议。

    Args: units, inference, monkeypatch。
    """
    live = _live(units, monkeypatch)
    sessions, model_id = MagicMock(), uuid.uuid4()
    reader = AcSourceReader(source=FakeAcSource(), timezone="UTC")
    advice = await ac_workflow_shutdown.analyze(
        sessions, reader, model_id, ShutdownQuery(TARGET_AT, 7, 2), inference
    )
    assert advice == HISTORICAL_ADVICE
    trial = await ac_shutdown_loss.predict(
        sessions,
        reader,
        model_id,
        ShutdownLossPredictIn(running_set=["K01", "K02"], at=AT),
        inference,
    )
    assert trial.status == "missing_readings"
    assert (
        await ac_shutdown_loss.predict_live(
            sessions, model_id, live, reader=reader, inference=inference
        )
        is None
    )
    inference.estimate.assert_not_awaited()
