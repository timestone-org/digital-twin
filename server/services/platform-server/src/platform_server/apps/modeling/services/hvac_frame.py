"""把已核对的空调观测装配成时序建模特征帧。"""

import math
from collections import Counter
from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from lib.errors import AppError
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_analysis import (
    ShutdownObservation,
    ShutdownObserver,
    read_shutdown_frames,
)
from platform_server.apps.hvac.services.ac_shutdown_trend import (
    TREND_COLUMNS,
    TREND_FRAME_COUNT,
    shutdown_trend,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_frames import (
    DECISION_METRICS,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    Frame,
)
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
    load_training_inputs,
)
from platform_server.apps.hvac.services.ac_workflow_features import (
    outdoor_value,
    raw_value,
    startup_raw_columns,
)
from platform_server.apps.hvac.services.ac_workflow_samples import (
    FEATURE_VERSION,
    OUTDOOR_METRICS,
    PREDICTION_READING_METRICS,
    MetricSpec,
    RoomUnit,
    StartConditions,
    TimeWindow,
    build_row,
    curate,
    feature_names,
    instant_compliance,
    load_prestart_samples,
    prediction_conditions,
)
from platform_server.apps.modeling.operators import (
    DTYPE_NUMBER,
    FrameColumn,
    OperatorError,
    Provenance,
    registry,
)
from platform_server.apps.modeling.operators.base import OperatorConfig
from platform_server.apps.modeling.operators.hvac_source import (
    HVAC_SOURCES,
    LOSS_TARGET,
    SHUTDOWN_TARGET,
    STARTUP_TARGET,
    HvacEventSourceConfig,
    HvacFrame,
    HvacShutdownSourceConfig,
    HvacSourceConfig,
    HvacSourceContract,
    HvacStartupSourceConfig,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.hvac_event_frame import (
    all_startup_events,
)
from platform_server.apps.modeling.services.run_executor import Sources
from platform_server.apps.modeling.services.sessions import Sessions

# 既有派生列的范围；完整开机特征另含逐机原值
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
_ROOM_FEATURES = frozenset(
    {
        "mean_temp",
        "mean_humidity",
        "temp_spread",
        "humidity_spread",
        "running_count",
        "hour_sin",
        "hour_cos",
        "month_sin",
        "month_cos",
        "is_work_hours",
        "workshop_enthalpy",
    }
)
_TARGETS = {
    "hvac_startup": STARTUP_TARGET,
    "hvac_shutdown": SHUTDOWN_TARGET,
    "hvac_shutdown_loss": LOSS_TARGET,
}
type _Sample = tuple[StartConditions, int]


async def prefetch(
    sessions: Sessions,
    graph: PipelineGraph,
    now: datetime,
    *,
    reader: AcSourceReader | None,
) -> Sources:
    """对 HVAC 源准备帧。Args: sessions, graph, now, reader, timezone。"""
    result = Sources(frames={})
    for node in graph.nodes:
        if node.operator not in HVAC_SOURCES:
            continue
        config = registry.get(node.operator).CONFIG_MODEL.model_validate(
            node.config
        )
        if reader is None:
            result.failures[node.id] = "工作进程未配置空调历史读数"
            continue
        try:
            if isinstance(config, HvacEventSourceConfig):
                frame = await all_startup_events(sessions, config, reader)
            elif isinstance(config, HvacShutdownSourceConfig):
                frame = await _shutdown(sessions, config, reader, now)
            else:
                frame = await _legacy_startup_frame(sessions, config, reader)
        except (AppError, OperatorError, TrainingRejected) as error:
            result.failures[node.id] = str(error)
        else:
            result.frames[node.id] = frame
    return result


async def _legacy_startup_frame(
    sessions: Sessions, config: OperatorConfig, reader: AcSourceReader
) -> HvacFrame:
    if not isinstance(config, HvacStartupSourceConfig):
        raise OperatorError("无法识别空调观测源配置")
    return await _startup(sessions, config, reader)


async def _startup(
    sessions: Sessions, config: HvacStartupSourceConfig, reader: AcSourceReader
) -> HvacFrame:
    """沿用冷启动有效事件口径。Args: sessions, config, reader。"""
    timezone = reader.timezone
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
        training_window_start=inputs.batch.window_start.isoformat(),
        training_window_end=inputs.batch.window_end.isoformat(),
        training_sample_count=len(checked.kept),
        readings_window="preceding_minute",
    )
    selected = _select_samples(samples, inputs.units, config.selected_set)
    retained = selected[-config.row_limit :]
    prior = await load_prestart_samples(reader, inputs.configuration, retained)
    frame = _make_frame(prior, inputs.configuration, config, source)
    return replace(
        frame,
        provenance=replace(
            frame.provenance, is_truncated=len(retained) < len(selected)
        ),
    )


async def _shutdown(
    sessions: Sessions,
    config: HvacShutdownSourceConfig,
    reader: AcSourceReader,
    now: datetime,
) -> HvacFrame:
    """观测全停后的连续达标时长。Args: sessions, config, reader, now。"""
    window = _shutdown_window(config, now)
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
    samples = await _read_shutdown_samples(
        reader, configuration, config, window
    )
    source = HvacSourceContract(
        (
            "hvac_shutdown_loss"
            if config.target == LOSS_TARGET
            else "hvac_shutdown"
        ),
        str(config.room_id),
        config.serial,
        configuration.fingerprint(),
        FEATURE_VERSION,
        running_set=config.running_set,
        input_mode=config.input_mode,
    )
    return _make_frame(samples, configuration, config, source)


def _shutdown_window(
    config: HvacShutdownSourceConfig, now: datetime
) -> TimeWindow:
    """按指定历史截止时刻或训练时刻生成回看区间。Args: config, now。"""
    try:
        end = (config.until or now).astimezone(UTC)
        start = end - timedelta(days=config.lookback_days)
    except OverflowError as error:
        raise OperatorError("历史窗口超出支持的日期范围") from error
    if end > now:
        raise OperatorError("历史窗口结束时刻不能晚于训练时刻")
    return TimeWindow(start=start, end=end)


_READ_WINDOW = timedelta(days=14)
type _Trends = dict[datetime, tuple[float, float] | None]


async def _read_shutdown_samples(
    reader: AcSourceReader,
    configuration: RoomConfiguration,
    config: HvacShutdownSourceConfig,
    window: TimeWindow,
) -> list[_Sample]:
    units = [entry.unit for entry in configuration.units]
    observer = ShutdownObserver(units, reader.timezone)
    trends: _Trends = {}
    tail: Sequence[Frame] = ()
    cursor = window.start
    while cursor < window.end:
        upper = min(cursor + _READ_WINDOW, window.end)
        frames = await read_shutdown_frames(
            reader,
            configuration,
            TimeWindow(cursor, upper),
            columns=_SHUTDOWN_METRICS,
        )
        start = len(observer.observed)
        observer.feed(frames)
        if config.input_mode == "trend_5m":
            context = [*tail, *frames]
            _capture_trends(
                trends,
                context,
                observer.observed[start:],
                units,
                reader.timezone,
            )
            tail = context[-TREND_FRAME_COUNT:]
        cursor = upper
    return _shutdown_samples(observer.observed, config, trends)


def _capture_trends(
    trends: _Trends,
    frames: Sequence[Frame],
    observations: Sequence[ShutdownObservation],
    units: Sequence[RoomUnit],
    timezone: str,
) -> None:
    positions = {frame.ts: index for index, frame in enumerate(frames)}
    for observed in observations:
        prior = observed.preceding
        end = positions[prior.ts] + 1
        trends[prior.ts] = shutdown_trend(
            frames[max(0, end - TREND_FRAME_COUNT) : end],
            units,
            prior.running,
            timezone=timezone,
        )


def _shutdown_samples(
    observations: Sequence[ShutdownObservation],
    config: HvacShutdownSourceConfig,
    trends: _Trends,
) -> list[_Sample]:
    """按已观察标签生成训练行。Args: observations, config, trends。"""
    samples: list[_Sample] = []
    for observed in observations:
        minutes = (
            observed.loss_minutes
            if config.target == LOSS_TARGET
            else observed.hold_minutes
        )
        if minutes is None:
            continue
        preceding = observed.preceding
        trend = trends.get(preceding.ts)
        if config.input_mode == "trend_5m" and trend is None:
            continue
        conditions = StartConditions(
            started_at=observed.started_at,
            running_set=tuple(sorted(preceding.running)),
            idle_minutes=None,
            readings=preceding.readings,
            shutdown_trend=trend,
        )
        samples.append((conditions, minutes))
    if config.target == LOSS_TARGET and not samples:
        raise OperatorError("没有同时具备所选停前特征与首次实测失标标签的事件")
    return samples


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
    positions = (
        tuple(range(len(names)))
        if source.kind == "hvac_startup"
        else _feature_positions(names, config)
    )
    raw = startup_raw_columns(units) if source.kind == "hvac_startup" else {}
    metrics = tuple(raw.values())
    return HvacFrame(
        columns=_frame_columns([names[i] for i in positions], raw, source),
        rows=tuple(
            _row(
                row,
                units,
                configuration.timezone,
                positions,
                metrics,
            )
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
        source=_with_coverage(source, retained),
    )


def _frame_columns(
    derived: Sequence[str],
    raw: dict[str, tuple[str, MetricSpec]],
    source: HvacSourceContract,
) -> tuple[FrameColumn, ...]:
    """组织派生列、带单位的原始测点及标签。Args: derived, raw, source。"""
    names = (
        (*derived, *TREND_COLUMNS)
        if source.input_mode == "trend_5m"
        else derived
    )
    target = _TARGETS[source.kind]
    return (
        *(FrameColumn(name, name, DTYPE_NUMBER) for name in names),
        *(
            FrameColumn(
                key, f"{serial} {metric.name}", DTYPE_NUMBER, unit=metric.unit
            )
            for key, (serial, metric) in raw.items()
        ),
        *(
            FrameColumn(metric.key, metric.name, DTYPE_NUMBER, unit=metric.unit)
            for metric in OUTDOOR_METRICS
            if source.kind == "hvac_startup"
        ),
        *(
            (
                FrameColumn(
                    "instant_compliance", "开机前温湿度达标", DTYPE_NUMBER
                ),
            )
            if source.kind == "hvac_startup"
            else ()
        ),
        FrameColumn(target, target, DTYPE_NUMBER, unit="min"),
    )


def _with_coverage(
    source: HvacSourceContract, retained: Sequence[_Sample]
) -> HvacSourceContract:
    if source.kind == "hvac_startup":
        counts = Counter(
            "+".join(sorted(row.running_set)) for row, _ in retained
        )
        source = replace(source, training_group_counts=dict(counts))
    return source


def _feature_positions(
    names: Sequence[str], config: HvacSourceConfig
) -> tuple[int, ...]:
    """保留可在推理时取得的所选特征。Args: names, config。"""
    if config.feature_set == "room":
        return tuple(
            at
            for at, name in enumerate(names)
            if name in _ROOM_FEATURES or name.startswith(("run_", "winter_"))
        )
    return tuple(
        at for at, name in enumerate(names) if name not in _UNAVAILABLE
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
    raw: Sequence[tuple[str, MetricSpec]],
) -> tuple[float | None, ...]:
    """列序与现有空调特征向量一致。Args: sample, units, timezone, positions。"""
    conditions, minutes = sample
    values = build_row(
        (
            conditions
            if raw
            else prediction_conditions(conditions, should_keep_idle=False)
        ),
        units=units,
        timezone=timezone,
    )
    return (
        *(
            values[at] if math.isfinite(values[at]) else None
            for at in positions
        ),
        *(conditions.shutdown_trend or ()),
        *(raw_value(conditions, serial, metric) for serial, metric in raw),
        *(
            outdoor_value(conditions, metric)
            for metric in OUTDOOR_METRICS
            if raw
        ),
        *(
            (instant_compliance(conditions, units=units, timezone=timezone),)
            if raw
            else ()
        ),
        float(minutes),
    )
