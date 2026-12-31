"""模型推理服务：提供开机时长试算与开机策略推荐能力。"""

import asyncio
import math
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from itertools import combinations

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.datasets import (
    GROUP_TEMPERATURE,
    RAW_MINUTE_METRICS,
)
from platform_server.apps.hvac.errors import (
    ModelConfigInvalid,
    ModelNotReady,
)
from platform_server.apps.hvac.modeling.evaluation import set_key
from platform_server.apps.hvac.modeling.features import (
    StartConditions,
)
from platform_server.apps.hvac.prediction_modes import (
    PredictionMode,
    require_startup,
)
from platform_server.apps.hvac.schemas import (
    PredictIn,
    PredictReadingsIn,
    RecommendIn,
)
from platform_server.apps.hvac.schemas.ac_compliance import (
    EffectiveComplianceOut,
)
from platform_server.apps.hvac.services import ac_model_service
from platform_server.apps.hvac.services.ac_compliance_service import (
    effective_compliance,
)
from platform_server.apps.hvac.services.ac_startup_frames import (
    is_plausible_celsius,
)
from platform_server.apps.hvac.services.ac_startup_windows import (
    WINDOW_COLUMNS,
    startup_windows,
)
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
    load_targets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.jsonshape import as_dict
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

# 摄氏读数的指标：越出可信区间按缺测处理，与训练、实时读数同一口径
_CELSIUS_METRICS = frozenset(
    metric.key
    for metric in RAW_MINUTE_METRICS
    if metric.group == GROUP_TEMPERATURE and "steam" not in metric.key
)
_WORKFLOW_RECOMMEND_TIMEOUT_S = 10.0  # 工作流推荐超时时间（秒）


@dataclass(frozen=True)
class PredictResult:
    """单次试算的预测结果。"""

    p10: float | None
    p50: float
    p90: float | None
    instant_probability: float | None
    is_in_serving_sets: bool
    # 答话的是这个组合的专属子模型，还是房间共用模型在兜底
    is_dedicated: bool
    trained_at: datetime
    timezone: str
    selection_model_id: uuid.UUID | None = None
    effective_at: datetime | None = None
    compliance: tuple[EffectiveComplianceOut, ...] = ()
    workflow_model_version_id: uuid.UUID | None = None
    training_coverage: int | None = None


@dataclass(frozen=True)
class RecommendEntry:
    """单个开机组合的推荐结果。"""

    running_set: tuple[str, ...]
    set_key: str
    instant_probability: float | None
    p10: float | None
    p50: float
    p90: float | None
    is_dedicated: bool
    is_recommended: bool
    is_in_serving_sets: bool = True
    workflow_model_version_id: uuid.UUID | None = None


@dataclass(frozen=True)
class RecommendResult:
    """全部服务组合排序后的推荐结果。"""

    entries: list[RecommendEntry]
    trained_at: datetime
    timezone: str
    selection_model_id: uuid.UUID | None = None
    effective_at: datetime | None = None
    compliance: tuple[EffectiveComplianceOut, ...] = ()


async def _serving_context(
    sessions: Sessions, model_id: uuid.UUID, timezone: str
) -> tuple[WorkflowTargets, list[list[str]]]:
    """读取模型可用的工作流目标与服务组合。

    Args: sessions, model_id, timezone。
    """
    async with sessions.session() as session:
        model = await ac_model_service.get_model(session, model_id)
        require_startup(model.prediction_mode)
        targets = await load_targets(session, model_id, timezone, model=model)
        if targets is None:
            raise ModelNotReady("该预测配置尚未绑定可用的开机工作流版本")
        return targets, model.serving_sets


async def _windows(
    targets: WorkflowTargets,
    inference: WorkflowInference | None,
    at: datetime,
    groups: list[list[str]],
) -> dict[str, float] | None:
    """按需读取指定时刻的开机特征窗口数据。

    Args: targets, inference, at, groups。
    """
    needs_windows = any(
        target is not None
        and not set(WINDOW_COLUMNS).isdisjoint(target.columns)
        for group in groups
        for target in [targets.for_group("hvac_startup", group)]
    )
    if not needs_windows or inference is None or inference.reader is None:
        return None
    found = await startup_windows(
        inference.reader, targets.configuration.units, [at]
    )
    return found[at]


@dataclass(frozen=True)
class _PreparedReadings:
    """按窗口校验模式预构建的试算读数字典对。"""

    readings: Mapping[str, Mapping[str, float | None]]
    raw_readings: Mapping[str, Mapping[str, float | None]]


async def _estimate(
    targets: WorkflowTargets,
    inference: WorkflowInference | None,
    payload: PredictIn | RecommendIn,
    group: list[str],
    windows: dict[str, float] | None = None,
    *,
    prepared_cache: dict[bool, _PreparedReadings] | None = None,
) -> tuple[float, FrozenRegression] | None:
    """为指定开机组合计算预测时长。

    Args: targets, inference, payload, group, windows, prepared_cache。
    """
    unknown = sorted(set(group) - set(targets.configuration.members))
    if unknown:
        raise ModelConfigInvalid(f"开机组合含未知机组：{unknown}")
    version = targets.for_group("hvac_startup", group)
    if inference is None or version is None:
        return None
    source = as_dict(version.serving.get("hvac_source"))
    should_use_preceding_minute = (
        source.get("readings_window") == "preceding_minute"
    )
    prepared = _resolve_prepared(
        payload,
        should_use_preceding_minute=should_use_preceding_minute,
        cache=prepared_cache,
    )
    conditions = _conditions_of(
        payload, group, should_use_preceding_minute, prepared=prepared
    )
    if payload.readings and not (
        conditions.readings or conditions.raw_readings
    ):
        return None
    value = await inference.estimate(
        version,
        targets.configuration,
        replace(conditions, minute_windows=windows),
    )
    if value is None or not math.isfinite(value) or value < 0:
        return None
    return value, version


def _training_coverage(version: FrozenRegression, key: str) -> int | None:
    """读取指定组合在工作流训练中的覆盖行数。Args: version, key。"""
    source = as_dict(version.serving.get("hvac_source"))
    if "training_group_counts" not in source:
        return None
    count = as_dict(source["training_group_counts"]).get(key)
    return count if isinstance(count, int) and count > 0 else 0


async def predict_with_workflow(
    sessions: Sessions,
    model_id: uuid.UUID,
    payload: PredictIn,
    *,
    timezone: str,
    inference: WorkflowInference | None,
) -> PredictResult:
    """使用匹配房间与组合的工作流版本进行试算。

    Args: sessions, model_id, payload, timezone, inference。
    """
    targets, groups = await _serving_context(sessions, model_id, timezone)
    at = payload.at or utcnow()
    group = sorted(set(payload.running_set))
    scored = await _estimate(
        targets,
        inference,
        payload.model_copy(update={"at": at}),
        group,
        await _windows(targets, inference, at, [group]),
    )
    if scored is None:
        raise ModelNotReady("当前组合没有可用的工作流预测")
    value, version = scored
    return PredictResult(
        p10=None,
        p50=value,
        p90=None,
        instant_probability=None,
        is_in_serving_sets=any(sorted(g) == group for g in groups),
        is_dedicated=("hvac_startup", tuple(group)) in targets.targets,
        trained_at=version.created_at,
        timezone=timezone,
        effective_at=at,
        workflow_model_version_id=version.id,
        training_coverage=_training_coverage(version, set_key(group)),
        compliance=tuple(
            effective_compliance(
                [u.unit for u in targets.configuration.units], at, timezone
            )
        ),
    )


async def recommend_with_targets(
    targets: WorkflowTargets | None,
    serving_sets: Sequence[Sequence[str]],
    prediction_mode: PredictionMode | None,
    payload: RecommendIn,
    *,
    timezone: str,
    inference: WorkflowInference | None,
) -> RecommendResult:
    """使用预加载的工作流目标对候选开机组合排序推荐。

    Args: targets, serving_sets, prediction_mode, payload, timezone, inference。
    """
    require_startup(prediction_mode)
    if targets is None:
        raise ModelNotReady("该预测配置尚未绑定可用的开机工作流版本")
    at = payload.at or utcnow()
    payload = payload.model_copy(update={"at": at})
    configured = {tuple(sorted(g)) for g in serving_sets}
    units = sorted(set(payload.comparison_units))
    if not set(units) <= set(targets.configuration.members):
        raise ModelConfigInvalid("比较范围含其他房间的机组")
    groups = sorted(
        configured
        | {
            g
            for size in range(1, len(units) + 1)
            for g in combinations(units, size)
        }
    )
    scores = await _score_groups(targets, inference, payload, groups, at)
    entries, trained_at = _rank_workflow_results(
        groups, scores, targets, configured
    )
    return RecommendResult(
        entries,
        trained_at,
        timezone,
        effective_at=at,
        compliance=tuple(
            effective_compliance(
                [u.unit for u in targets.configuration.units], at, timezone
            )
        ),
    )


async def recommend_with_workflow(
    sessions: Sessions,
    model_id: uuid.UUID,
    payload: RecommendIn,
    *,
    timezone: str,
    inference: WorkflowInference | None,
) -> RecommendResult:
    """按工作流预测时长对候选开机组合排序推荐。

    Args: sessions, model_id, payload, timezone, inference。
    """
    targets, serving = await _serving_context(sessions, model_id, timezone)
    return await recommend_with_targets(
        targets,
        serving,
        "startup",
        payload,
        timezone=timezone,
        inference=inference,
    )


async def _score_groups(
    targets: WorkflowTargets,
    inference: WorkflowInference | None,
    payload: RecommendIn,
    groups: list[tuple[str, ...]],
    at: datetime,
) -> list[tuple[float, FrozenRegression] | None]:
    """在超时限制内计算各候选组合的预测值。

    Args: targets, inference, payload, groups, at。
    """
    prepared_cache: dict[bool, _PreparedReadings] = {}
    try:
        async with asyncio.timeout(_WORKFLOW_RECOMMEND_TIMEOUT_S):
            windows = await _windows(
                targets, inference, at, [list(g) for g in groups]
            )
            return await asyncio.gather(
                *(
                    _estimate(
                        targets,
                        inference,
                        payload,
                        list(g),
                        windows,
                        prepared_cache=prepared_cache,
                    )
                    for g in groups
                )
            )
    except TimeoutError as exc:
        raise ModelNotReady("等待工作流预测超时") from exc


def _rank_workflow_results(
    groups: list[tuple[str, ...]],
    scores: list[tuple[float, FrozenRegression] | None],
    targets: WorkflowTargets,
    configured: set[tuple[str, ...]],
) -> tuple[list[RecommendEntry], datetime]:
    """汇总并排序各组合预测结果，标记首选推荐。

    Args: groups, scores, targets, configured。
    """
    entries: list[RecommendEntry] = []
    dates: list[datetime] = []
    for group, score in zip(groups, scores, strict=True):
        if score is None:
            continue
        value, version = score
        dates.append(version.created_at)
        entries.append(
            RecommendEntry(
                group,
                set_key(group),
                None,
                None,
                value,
                None,
                ("hvac_startup", group) in targets.targets,
                False,
                group in configured,
                version.id,
            )
        )
    if not dates:
        raise ModelNotReady("该房间没有可用的工作流预测，请核对版本绑定或重训")
    entries.sort(
        key=lambda row: (
            not row.is_in_serving_sets,
            row.p50,
            len(row.running_set),
            row.set_key,
        )
    )
    entries[0] = replace(
        entries[0], is_recommended=entries[0].is_in_serving_sets
    )
    return entries, max(dates)


def _build_prepared_readings(
    payload: PredictIn | RecommendIn,
    at: datetime,
    *,
    should_use_preceding_minute: bool,
) -> _PreparedReadings:
    """按窗口校验口径提取可信读数与原始读数。

    Args: payload, at, should_use_preceding_minute。
    """
    return _PreparedReadings(
        raw_readings={
            serial: (
                reading.raw_values
                if reading.raw_values is not None
                else _numeric_input(reading)
            )
            for serial, reading in payload.readings.items()
            if _in_window(
                reading.raw_sampled_at or reading.sampled_at,
                at,
                should_use_preceding_minute,
            )
        },
        readings={
            serial: _plausible(reading)
            for serial, reading in payload.readings.items()
            if _in_window(reading.sampled_at, at, should_use_preceding_minute)
        },
    )


def _resolve_prepared(
    payload: PredictIn | RecommendIn,
    *,
    should_use_preceding_minute: bool,
    cache: dict[bool, _PreparedReadings] | None,
) -> _PreparedReadings:
    """按窗口校验口径复用或懒构建试算读数字典对。

    Args: payload, should_use_preceding_minute, cache。
    """
    if cache is not None and should_use_preceding_minute in cache:
        return cache[should_use_preceding_minute]
    built = _build_prepared_readings(
        payload,
        payload.at or utcnow(),
        should_use_preceding_minute=should_use_preceding_minute,
    )
    if cache is not None:
        cache[should_use_preceding_minute] = built
    return built


def _conditions_of(
    payload: PredictIn | RecommendIn,
    running: list[str],
    should_use_preceding_minute: bool,
    *,
    prepared: _PreparedReadings | None = None,
) -> StartConditions:
    """将试算或推荐入参转换为起始条件。

    Args: payload, running, should_use_preceding_minute, prepared。
    """
    at = payload.at or utcnow()
    resolved = (
        prepared
        if prepared is not None
        else _build_prepared_readings(
            payload,
            at,
            should_use_preceding_minute=should_use_preceding_minute,
        )
    )
    return StartConditions(
        started_at=at,
        running_set=tuple(running),
        idle_minutes=payload.idle_minutes,
        raw_readings=resolved.raw_readings,
        readings=resolved.readings,
    )


def _in_window(
    sample: datetime | None, at: datetime, should_check: bool
) -> bool:
    """判断读数采样时刻是否落在目标前一分钟窗口内。

    Args: sample, at, should_check。
    """
    return (
        not should_check
        or sample is None
        or at - timedelta(minutes=1) <= sample < at
    )


def _numeric_input(reading: PredictReadingsIn) -> dict[str, float]:
    """提取读数输入中的有效数值指标。Args: reading。"""
    return reading.model_dump(
        exclude={"sampled_at", "raw_sampled_at", "raw_values"},
        exclude_none=True,
    )


def _plausible(reading: PredictReadingsIn) -> dict[str, float]:
    """提取机组读数并剔除超出可信区间的温度值。Args: reading。"""
    return {
        metric: value
        for metric, value in _numeric_input(reading).items()
        if metric not in _CELSIUS_METRICS or is_plausible_celsius(value)
    }
