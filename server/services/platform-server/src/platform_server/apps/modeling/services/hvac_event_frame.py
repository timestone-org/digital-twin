"""装配全部空调开机事件特征与审计字段帧。"""

import math
from dataclasses import astuple, replace

from platform_server.apps.hvac.services.ac_event_observations import (
    EventBatch,
    read_event_batch,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_windows import (
    WINDOW_COLUMNS,
    startup_windows,
)
from platform_server.apps.hvac.services.ac_workflow_features import (
    startup_raw_columns,
    workflow_features,
)
from platform_server.apps.hvac.services.ac_workflow_samples import (
    FEATURE_VERSION,
    OUTDOOR_METRICS,
    RoomUnit,
    StartConditions,
    feature_names,
    load_prestart_samples,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    ROLE_TARGET,
    CellValue,
    FrameColumn,
    Provenance,
)
from platform_server.apps.modeling.operators.hvac_event_filter import (
    AUDIT_COLUMNS,
)
from platform_server.apps.modeling.operators.hvac_source import (
    STARTUP_TARGET,
    HvacEventSourceConfig,
    HvacFrame,
    HvacSourceContract,
)
from platform_server.apps.modeling.services.sessions import Sessions


async def all_startup_events(
    sessions: Sessions, config: HvacEventSourceConfig, reader: AcSourceReader
) -> HvacFrame:
    """按批次读取全部开机事件并构建特征帧。Args: sessions, config, reader。"""
    async with sessions.session() as session:
        data = await read_event_batch(
            session,
            config.room_id,
            config.precomputed_batch_id,
            reader.timezone,
        )
    samples = await load_prestart_samples(
        reader, data.configuration, data.observations
    )
    windows = await startup_windows(
        reader, data.configuration.units, [c.started_at for c, _ in samples]
    )
    samples = [
        (replace(c, minute_windows=windows[c.started_at]), y)
        for c, y in samples
    ]
    units = sorted(
        (entry.unit for entry in data.configuration.units),
        key=lambda unit: unit.serial,
    )
    columns = _features(units)
    batch = data.batch
    return HvacFrame(
        columns=(
            *columns,
            FrameColumn(
                STARTUP_TARGET,
                STARTUP_TARGET,
                DTYPE_NUMBER,
                role=ROLE_TARGET,
                unit="min",
            ),
            *AUDIT_COLUMNS,
        ),
        rows=_rows(samples, data, columns),
        index=tuple(int(c.started_at.timestamp() * 1000) for c, _ in samples),
        source=_source(data, config),
        provenance=Provenance(
            since=batch.window_start,
            until=batch.window_end,
            observed_until=samples[-1][0].started_at if samples else None,
        ),
    )


def _features(units: list[RoomUnit]) -> tuple[FrameColumn, ...]:
    """构建开机事件特征列定义。Args: units。"""
    raw = startup_raw_columns(units)
    return (
        *(FrameColumn(n, n, DTYPE_NUMBER) for n in feature_names(units)),
        *(
            FrameColumn(k, f"{serial} {m.name}", DTYPE_NUMBER, unit=m.unit)
            for k, (serial, m) in raw.items()
        ),
        *(
            FrameColumn(m.key, m.name, DTYPE_NUMBER, unit=m.unit)
            for m in OUTDOOR_METRICS
        ),
        *(FrameColumn(key, key, DTYPE_NUMBER) for key in WINDOW_COLUMNS),
        FrameColumn("instant_compliance", "开机前温湿度达标", DTYPE_NUMBER),
    )


def _rows(
    samples: list[tuple[StartConditions, float | None]],
    data: EventBatch,
    columns: tuple[FrameColumn, ...],
) -> tuple[tuple[CellValue, ...], ...]:
    """生成事件样本对应的特征与审计值行。Args: samples, data, columns。"""
    keys = tuple(c.key for c in columns)
    rows: list[tuple[CellValue, ...]] = []
    for conditions, duration in samples:
        values = workflow_features(
            data.configuration, conditions, keys, is_complete_startup=True
        )
        rows.append(
            (
                *(
                    values[k] if math.isfinite(values[k]) else None
                    for k in keys
                ),
                duration,
                *astuple(data.facts[conditions.started_at]),
            )
        )
    return tuple(rows)


def _source(
    data: EventBatch, config: HvacEventSourceConfig
) -> HvacSourceContract:
    """生成事件源帧的来源契约描述。Args: data, config。"""
    batch = data.batch
    return HvacSourceContract(
        "hvac_startup",
        str(config.room_id),
        None,
        data.configuration.fingerprint(),
        FEATURE_VERSION,
        precomputed_batch_id=(
            str(config.precomputed_batch_id)
            if config.precomputed_batch_id
            else None
        ),
        precomputed_batch_fingerprint=batch.params_fingerprint,
        precomputed_batch_logic_version=batch.logic_version,
        training_window_start=batch.window_start.isoformat(),
        training_window_end=batch.window_end.isoformat(),
        readings_window="preceding_minute",
    )
