"""空调来源的特征帧契约。"""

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
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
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
from platform_server.apps.modeling.services.hvac_frame import _make_frame

_ROOM_ID = UUID("00000000-0000-0000-0000-000000000001")
_START = datetime(2026, 9, 1, tzinfo=UTC)


def _configuration() -> RoomConfiguration:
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
    assert "idle_minutes" not in frame.keys
    assert frame.source == source


def test_single_unit_source_refuses_to_manufacture_training_rows() -> None:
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


def test_startup_source_preserves_explicit_precomputed_batch_provenance() -> (
    None
):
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
    with pytest.raises(ValidationError, match=message):
        HvacSourceConfig(
            room_id=_ROOM_ID, serial=serial, running_set=running_set
        )
