"""空调来源的特征帧契约。"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID

import pytest
from pydantic import ValidationError

from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.schemas import PredictIn
from platform_server.apps.hvac.services.ac_model_predictor import _conditions_of
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow_features import (
    workflow_features,
)
from platform_server.apps.hvac.services.ac_workflow_samples import (
    load_prestart_samples,
)
from platform_server.apps.modeling.operators import OperatorError
from platform_server.apps.modeling.operators.base import PREFETCHED_KEY
from platform_server.apps.modeling.operators.hvac_source import (
    SHUTDOWN_TARGET,
    STARTUP_TARGET,
    HvacShutdownSource,
    HvacShutdownSourceConfig,
    HvacSourceConfig,
    HvacSourceContract,
    HvacStartupSource,
    HvacStartupSourceConfig,
)
from platform_server.apps.modeling.services.hvac_frame import (
    _make_frame,
    _shutdown_window,
)
from unit.source_fakes import FakeAcSource

_ROOM_ID = UUID("00000000-0000-0000-0000-000000000001")  # 测试空调房 ID
_START = datetime(2026, 9, 1, tzinfo=UTC)  # 测试基准起始时刻


def _configuration() -> RoomConfiguration:
    """构造含两台机组的测试空调房配置。"""
    rules = ExtractionRules()
    units = tuple(
        BoundUnit(
            RoomUnit(
                serial, {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))}
            ),
            f"source_{serial}",
        )
        for serial in ("K01", "K02")
    )
    return RoomConfiguration(
        units=units,
        members=("K01", "K02"),
        timezone="Asia/Shanghai",
        rules_fingerprint=rules.fingerprint(),
        rules=rules,
    )


def _conditions(
    running_set: tuple[str, ...], elapsed_minutes: int
) -> StartConditions:
    """构造指定运行组合与偏移分钟的启动条件。

    Args: running_set, elapsed_minutes。
    """
    return StartConditions(
        started_at=_START + timedelta(minutes=elapsed_minutes),
        running_set=running_set,
        idle_minutes=5,
        readings={
            "K01": {METRIC_WORKSHOP_TEMP: 28.0},
            "K02": {METRIC_WORKSHOP_TEMP: 24.0},
        },
    )


def test_single_unit_source_uses_only_exact_observations() -> None:
    """验证单机来源仅纳入精确匹配该机组的观测样本。"""
    config = _configuration()
    source = HvacSourceContract(
        "hvac_startup", str(_ROOM_ID), "K01", config.fingerprint(), 4
    )

    frame = _make_frame(
        [
            (_conditions(("K01",), 3), 13),
            (_conditions(("K01", "K02"), 2), 30),
            (_conditions(("K01",), 1), 11),
        ],
        config,
        HvacSourceConfig(room_id=_ROOM_ID, serial="K01"),
        source,
    )

    assert frame.values_of(STARTUP_TARGET) == [11.0, 13.0]
    assert frame.values_of("worst_temp_over") == [3.0, 3.0]
    assert frame.values_of("run_K02") == [0.0, 0.0]
    assert frame.values_of("idle_minutes") == [5.0, 5.0]
    assert frame.source == replace(source, training_group_counts={"K01": 2})


def test_shutdown_history_requires_a_bounded_past_window() -> None:
    """验证停机来源要求带时区且位于合理过去范围内的历史窗口。"""
    config = HvacShutdownSourceConfig(room_id=_ROOM_ID)
    window = _shutdown_window(config, _START)
    assert window.start == _START - timedelta(days=14)
    assert window.end == _START
    with pytest.raises(ValidationError, match="timezone"):
        HvacShutdownSourceConfig.model_validate(
            {"room_id": _ROOM_ID, "until": "2026-08-14T00:00:00"}
        )
    for at in ("2026-12-31T00:00:00Z", "0001-01-01T00:00:00Z"):
        invalid = HvacShutdownSourceConfig.model_validate(
            {"room_id": _ROOM_ID, "until": at}
        )
        with pytest.raises(OperatorError, match="历史窗口"):
            _shutdown_window(invalid, _START)


def test_censored_hold_target_rejects_trend_mode() -> None:
    """验证删失保持目标配置拒绝趋势输入模式。"""
    with pytest.raises(ValidationError, match="仅适用于首次失标"):
        HvacShutdownSourceConfig.model_validate(
            {"room_id": _ROOM_ID, "input_mode": "trend_5m"}
        )


def test_single_unit_source_refuses_to_manufacture_training_rows() -> None:
    """验证无匹配单机观测时构帧抛出算子错误。"""
    config = _configuration()
    source = HvacSourceContract(
        "hvac_startup", str(_ROOM_ID), "K02", config.fingerprint(), 4
    )
    with pytest.raises(OperatorError, match="没有符合"):
        _make_frame(
            [(_conditions(("K01", "K02"), 1), 11)],
            config,
            HvacSourceConfig(room_id=_ROOM_ID, serial="K02"),
            source,
        )


def test_loss_source_freezes_exact_target_without_hold_label() -> None:
    """验证失标来源冻结精确目标列且不包含保持时长标签。"""
    configuration = _configuration()
    config = HvacShutdownSourceConfig.model_validate(
        {"room_id": _ROOM_ID, "target": "loss_minutes", "feature_set": "room"}
    )
    assert HvacShutdownSourceConfig(room_id=_ROOM_ID).target == "hold_minutes"
    source = HvacSourceContract(
        "hvac_shutdown_loss",
        str(_ROOM_ID),
        None,
        configuration.fingerprint(),
        4,
    )
    frame = _make_frame(
        [(_conditions(("K01",), 1), 7)], configuration, config, source
    )
    assert frame.values_of("loss_minutes") == [7.0]
    assert "hold_minutes" not in frame.keys
    assert "duration_minutes" not in frame.keys
    assert "fresh_air_temp" not in frame.keys
    assert frame.values_of("run_K02") == [0.0]
    assert frame.values_of("temp_spread") == [4.0]
    operator = HvacShutdownSource(config)
    operator.run({PREFETCHED_KEY: frame})
    fitted = operator.dump_fitted()
    assert fitted is not None
    assert fitted["kind"] == "hvac_shutdown_loss"


def test_startup_source_preserves_explicit_precomputed_batch_provenance() -> (
    None
):
    """验证启动来源保留显式指定的预计算批次溯源元数据。"""
    configuration = _configuration()
    batch = UUID("00000000-0000-0000-0000-000000000010")
    payload = {"room_id": str(_ROOM_ID), "precomputed_batch_id": str(batch)}
    chosen = HvacStartupSourceConfig.model_validate(payload)
    with pytest.raises(ValidationError):
        HvacShutdownSourceConfig.model_validate(payload)
    source = HvacSourceContract(
        "hvac_startup",
        str(_ROOM_ID),
        None,
        configuration.fingerprint(),
        4,
        precomputed_batch_id=str(batch),
        precomputed_batch_fingerprint="original-v1-fingerprint",
        precomputed_batch_logic_version=1,
    )
    frame = _make_frame(
        [(_conditions(("K01",), 1), 11)], configuration, chosen, source
    )
    operator = HvacStartupSource(chosen)
    operator.run({PREFETCHED_KEY: frame})
    frozen = operator.dump_fitted()
    assert frozen is not None
    assert frozen["precomputed_batch_id"] == str(batch)
    assert frozen["precomputed_batch_fingerprint"] == "original-v1-fingerprint"
    assert frozen["precomputed_batch_logic_version"] == 1
    assert frozen["configuration_fingerprint"] == configuration.fingerprint()


@pytest.mark.parametrize(
    ("config_class", "operator_class", "kind", "target"),
    [
        (
            HvacStartupSourceConfig,
            HvacStartupSource,
            "hvac_startup",
            STARTUP_TARGET,
        ),
        (
            HvacShutdownSourceConfig,
            HvacShutdownSource,
            "hvac_shutdown",
            SHUTDOWN_TARGET,
        ),
    ],
)
def test_exact_running_set_excludes_single_unit_observations(
    config_class: type[HvacSourceConfig],
    operator_class: type[HvacStartupSource] | type[HvacShutdownSource],
    kind: Literal["hvac_startup", "hvac_shutdown"],
    target: str,
) -> None:
    """验证精确运行组合过滤掉单机观测并归一化组合顺序。

    Args: config_class, operator_class, kind, target。
    """
    config = _configuration()
    selected = config_class(room_id=_ROOM_ID, running_set=("K02", "K01"))
    assert selected.running_set == ("K01", "K02")
    source = HvacSourceContract(
        kind,
        str(_ROOM_ID),
        None,
        config.fingerprint(),
        4,
        running_set=selected.running_set,
    )
    frame = _make_frame(
        [
            (_conditions(("K01", "K02"), 3), 13),
            (_conditions(("K01",), 2), 20),
            (_conditions(("K01", "K02"), 1), 11),
        ],
        config,
        selected,
        source,
    )
    assert frame.values_of(target) == [11.0, 13.0]
    operator = operator_class(selected)
    operator.run({PREFETCHED_KEY: frame})
    fitted = operator.dump_fitted()
    assert fitted is not None
    assert fitted["running_set"] == ["K01", "K02"]


@pytest.mark.parametrize(
    ("running_set", "serial", "message"),
    [
        (("K01",), None, "at least 2"),
        (("K01", " K01 "), None, "重复"),
        (("K01", "K02"), "K01", "只填一项"),
    ],
)
def test_running_set_rejects_invalid_scope(
    running_set: tuple[str, ...], serial: str | None, message: str
) -> None:
    """验证无效运行组合或与单机范围冲突的配置被拒绝。

    Args: running_set, serial, message。
    """
    with pytest.raises(ValidationError, match=message):
        HvacSourceConfig(
            room_id=_ROOM_ID, serial=serial, running_set=running_set
        )


def _prestart_query() -> PredictIn:
    """构造含两台机组读数的启动前推理请求。"""
    return PredictIn.model_validate(
        {
            "running_set": ["K01"],
            "at": _START,
            "readings": {
                "K01": {
                    "fan_frequency": 0.0,
                    "outdoor_temp": -3.0,
                    "outdoor_humidity": 73,
                    "raw_values": {
                        "fan_frequency": 0.0,
                        "heat_steam_temp": 121.0,
                        "workshop_temp_avg": 89.0,
                        "outdoor_temp": -3.0,
                        "outdoor_humidity": 73.0,
                    },
                    "heat_steam_temp": 121.0,
                    "sampled_at": _START - timedelta(minutes=1),
                },
                "K02": {
                    "supply_air_temp": 18.5,
                    "sampled_at": _START - timedelta(seconds=1),
                },
            },
        }
    )


def test_startup_raw_columns_match_inference_and_keep_stopped_units() -> None:
    """验证启动原始特征列与推理特征一致并保留停机机组字段。"""
    configuration = _configuration()
    query = _prestart_query()
    conditions = _conditions_of(query, ["K01"], True)
    source = HvacSourceContract(
        "hvac_startup", str(_ROOM_ID), None, configuration.fingerprint(), 4
    )
    frame = _make_frame(
        [(conditions, 12)],
        configuration,
        HvacStartupSourceConfig(room_id=_ROOM_ID, feature_set="room"),
        source,
    )
    raw = tuple(k for k in frame.keys if k.startswith("raw_"))
    assert len(raw) == 38
    values = workflow_features(
        configuration, conditions, frame.keys, is_complete_startup=True
    )
    for key, expected in {
        "outdoor_temp": -3.0,
        "outdoor_humidity": 73.0,
        "raw_K01_workshop_temp_avg": 89.0,
        "raw_K01_fan_frequency": 0.0,
        "raw_K01_heat_steam_temp": 121.0,
        "raw_K02_supply_air_temp": 18.5,
    }.items():
        assert frame.values_of(key) == [expected]
        assert values[key] == expected
    assert frame.values_of("raw_K02_fan_frequency") == [None]
    query.readings["K02"].sampled_at = _START
    assert "K02" not in _conditions_of(query, ["K01"], True).readings
    query.readings["K01"].sampled_at = _START - timedelta(seconds=61)
    assert not _conditions_of(query, ["K01"], True).readings
    assert set(_conditions_of(query, ["K01"], False).readings) == {"K01", "K02"}


async def test_training_replaces_first_running_frame_with_previous_minute() -> (
    None
):
    """验证训练样本加载使用启动前一分钟快照替代首帧运行数据。"""
    start = _conditions(("K01",), 0)
    local = start.started_at.replace(tzinfo=None)
    reader = AcSourceReader(
        timezone="UTC",
        source=FakeAcSource(
            samples=[
                {
                    "CT": local - timedelta(seconds=1),
                    "workshop_temp_avg": 23.0,
                    "fan_frequency": 0.0,
                },
                {"CT": local, "workshop_temp_avg": 28.0, "fan_frequency": 42.0},
            ]
        ),
    )
    later = replace(start, started_at=start.started_at + timedelta(minutes=3))
    prior, missing = await load_prestart_samples(
        reader, _configuration(), [(start, 11), (later, 15)]
    )
    conditions, minutes = prior
    assert conditions.started_at == start.started_at
    assert minutes == 11
    assert conditions.readings["K01"]["fan_frequency"] == 0
    assert conditions.readings["K01"]["workshop_temp_avg"] == 23
    assert conditions.readings["K01"]["supply_air_temp"] is None
    assert missing[0].readings == {}
