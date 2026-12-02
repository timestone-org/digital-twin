"""把已核对的空调观测装配成时序建模特征帧。"""

import math
from collections.abc import Sequence
from datetime import datetime, timedelta

from lib.errors import AppError
from platform_server.apps.hvac.services.ac_model_trainer import (
    TrainingRejected,
    load_training_inputs,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_analysis import (
    observe_shutdowns,
    read_shutdown_frames,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_frames import (
    DECISION_METRICS,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow_samples import (
    FEATURE_VERSION,
    PREDICTION_READING_METRICS,
    RoomUnit,
    StartConditions,
    TimeWindow,
    build_row,
    curate,
    feature_names,
    prediction_conditions,
)
from platform_server.apps.modeling.operators import (
    DTYPE_NUMBER,
    FrameColumn,
    OperatorError,
    Provenance,
    registry,
)
from platform_server.apps.modeling.operators.hvac_source import (
    HVAC_SOURCES,
    SHUTDOWN_TARGET,
    STARTUP_TARGET,
    HvacFrame,
    HvacShutdownSourceConfig,
    HvacSourceConfig,
    HvacSourceContract,
    HvacStartupSourceConfig,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.run_executor import Sources
from platform_server.apps.modeling.services.sessions import Sessions

# 自动下发没有停机时长、设定值、送回风读数。
_UNAVAILABLE = frozenset(
    {
        "idle_minutes",
        "setpoint_temp_gap",
        "setpoint_humidity_gap",
        "return_air_temp",
        "return_air_humidity",
        "supply_air_temp",
        "enthalpy_setpoint_gap",
        "fresh_return_temp_gap",
        "supply_return_temp_gap",
    }
)
_SHUTDOWN_METRICS = tuple(
    dict.fromkeys((*DECISION_METRICS, *PREDICTION_READING_METRICS))
)
type _Sample = tuple[StartConditions, int]


async def prefetch(
    sessions: Sessions,
    graph: PipelineGraph,
    now: datetime,
    *,
    reader: AcSourceReader | None,
    timezone: str | None,
) -> Sources:
    """对 HVAC 源准备帧。Args: sessions, graph, now, reader, timezone。"""
    result = Sources(frames={})
    for node in graph.nodes:
        if node.operator not in HVAC_SOURCES:
            continue
        config = registry.get(node.operator).CONFIG_MODEL.model_validate(
            node.config
        )
        try:
            if isinstance(config, HvacShutdownSourceConfig):
                if reader is None:
                    raise OperatorError("工作进程未配置空调历史读数")
                frame = await _shutdown(sessions, config, reader, now)
            elif (
                isinstance(config, HvacStartupSourceConfig)
                and timezone is not None
            ):
                frame = await _startup(sessions, config, timezone)
            else:
                raise OperatorError("工作进程未配置空调业务时区")
        except (AppError, OperatorError, TrainingRejected) as error:
            result.failures[node.id] = str(error)
        else:
            result.frames[node.id] = frame
    return result


async def _startup(
    sessions: Sessions, config: HvacStartupSourceConfig, timezone: str
) -> HvacFrame:
    """沿用冷启动有效事件口径。Args: sessions, config, timezone。"""
    async with sessions.session() as session:
        inputs = await load_training_inputs(
            session,
            config.room_id,
            timezone=timezone,
            precomputed_batch_id=config.precomputed_batch_id,
        )
    checked = curate(inputs.samples, units=inputs.units, timezone=timezone)
    samples = [
        (item.conditions, item.duration_minutes) for item in checked.kept
    ]
    source = HvacSourceContract(
        "hvac_startup",
        str(config.room_id),
        config.serial,
        inputs.configuration.fingerprint(),
        FEATURE_VERSION,
        running_set=config.running_set,
        precomputed_batch_id=(
            str(inputs.batch.id)
            if config.precomputed_batch_id is not None
            else None
        ),
        precomputed_batch_fingerprint=inputs.batch.params_fingerprint,
        precomputed_batch_logic_version=inputs.batch.logic_version,
    )
    return _make_frame(samples, inputs.configuration, config, source)


async def _shutdown(
    sessions: Sessions,
    config: HvacShutdownSourceConfig,
    reader: AcSourceReader,
    now: datetime,
) -> HvacFrame:
    """观测全停后的连续达标时长。Args: sessions, config, reader, now。"""
    async with sessions.session() as session:
        configuration = await load_configuration(
            session,
            config.room_id,
            timezone=reader.timezone,
            rules=ExtractionRules(),
        )
    units = [bound.unit for bound in configuration.units]
    if not units or len(units) != len(configuration.members):
        raise OperatorError("停机观测需要房间所有空调均绑定数据源")
    window = TimeWindow(
        start=now - timedelta(days=config.lookback_days), end=now
    )
    frames = await read_shutdown_frames(
        reader, configuration, window, columns=_SHUTDOWN_METRICS
    )
    samples = [
        (
            StartConditions(
                started_at=observed.started_at,
                running_set=tuple(sorted(observed.preceding.running)),
                idle_minutes=None,
                readings=observed.preceding.readings,
            ),
            observed.hold_minutes,
        )
        for observed in observe_shutdowns(
            frames, units, timezone=reader.timezone
        )
    ]
    source = HvacSourceContract(
        "hvac_shutdown",
        str(config.room_id),
        config.serial,
        configuration.fingerprint(),
        FEATURE_VERSION,
        running_set=config.running_set,
    )
    return _make_frame(samples, configuration, config, source)


def _make_frame(
    samples: Sequence[_Sample],
    configuration: RoomConfiguration,
    config: HvacSourceConfig,
    source: HvacSourceContract,
) -> HvacFrame:
    """输出与在线预测同口径的有限时序样本。

    Args: samples, configuration, config, source。
    """
    units = tuple(
        sorted(
            (bound.unit for bound in configuration.units),
            key=lambda item: item.serial,
        )
    )
    selected = _select_samples(samples, units, config.selected_set)
    retained = selected[-config.row_limit :]
    names = feature_names(units)
    positions = tuple(
        at for at, name in enumerate(names) if name not in _UNAVAILABLE
    )
    target = (
        STARTUP_TARGET if source.kind == "hvac_startup" else SHUTDOWN_TARGET
    )
    return HvacFrame(
        columns=(
            *(
                FrameColumn(names[at], names[at], DTYPE_NUMBER)
                for at in positions
            ),
            FrameColumn(target, target, DTYPE_NUMBER, unit="min"),
        ),
        rows=tuple(
            _row(row, units, configuration.timezone, positions)
            for row in retained
        ),
        index=tuple(
            int(row[0].started_at.timestamp() * 1000) for row in retained
        ),
        provenance=Provenance(
            since=retained[0][0].started_at,
            until=retained[-1][0].started_at,
            observed_until=retained[-1][0].started_at,
            is_truncated=len(retained) < len(selected),
        ),
        source=source,
    )


def _select_samples(
    samples: Sequence[_Sample],
    units: Sequence[RoomUnit],
    running_set: tuple[str, ...] | None,
) -> list[_Sample]:
    """匹配精确组合并保留观测时间顺序。Args: samples, units, running_set。"""
    if running_set is not None:
        missing = set(running_set).difference(unit.serial for unit in units)
        if missing:
            raise OperatorError(
                f"该房间里没有绑定数据源的指定空调：{'、'.join(sorted(missing))}"
            )
    selected = sorted(
        (
            sample
            for sample in samples
            if running_set is None or sample[0].running_set == running_set
        ),
        key=lambda sample: sample[0].started_at,
    )
    if not selected:
        raise OperatorError("没有符合该房间和空调组合的有效观测样本")

    return selected


def _row(
    sample: _Sample,
    units: Sequence[RoomUnit],
    timezone: str,
    positions: tuple[int, ...],
) -> tuple[float | None, ...]:
    """列序与现有空调特征向量一致。Args: sample, units, timezone, positions。"""
    conditions, minutes = sample
    values = build_row(
        prediction_conditions(conditions, should_keep_idle=False),
        units=units,
        timezone=timezone,
    )
    return (
        *(
            values[at] if math.isfinite(values[at]) else None
            for at in positions
        ),
        float(minutes),
    )
