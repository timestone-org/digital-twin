"""冻结工作流推理使用的房间特征。"""

from platform_server.apps.hvac.modeling.features import (
    StartConditions,
    build_row,
    feature_names,
    instant_compliance,
    prediction_conditions,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_shutdown_trend import TREND_COLUMNS


def workflow_features(
    configuration: RoomConfiguration,
    conditions: StartConditions,
    columns: tuple[str, ...],
) -> dict[str, float]:
    units = sorted(
        (unit.unit for unit in configuration.units),
        key=lambda unit: unit.serial,
    )
    values = build_row(
        prediction_conditions(
            conditions,
            should_keep_idle="instant_compliance" in columns,
        ),
        units=units,
        timezone=configuration.timezone,
    )
    by_name = dict(zip(feature_names(units), values, strict=True))
    if "instant_compliance" in columns:
        fact = instant_compliance(
            conditions, units=units, timezone=configuration.timezone
        )
        by_name["instant_compliance"] = float("nan") if fact is None else fact
    if conditions.shutdown_trend is not None:
        by_name.update(
            zip(TREND_COLUMNS, conditions.shutdown_trend, strict=True)
        )
    return by_name
