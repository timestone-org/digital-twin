"""模型面的推理侧：试算与开机策略推荐。纯计算，不训练也不碰外库。

写侧（建/改/删/入队）在 `ac_model_service`，读侧组装在 `ac_model_query`。
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from integration.legacy_hvac.artifact import (
    ArtifactRejected,
    ModelBundle,
    load,
    predict_mixture,
)
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_model_artifact_crud
from platform_server.apps.hvac.datasets import (
    GROUP_TEMPERATURE,
    RAW_MINUTE_METRICS,
)
from platform_server.apps.hvac.errors import (
    ModelArtifactUnusable,
    ModelConfigInvalid,
    ModelNotReady,
)
from platform_server.apps.hvac.modeling.evaluation import set_key
from platform_server.apps.hvac.modeling.features import (
    StartConditions,
    build_row,
    instant_compliance,
)
from platform_server.apps.hvac.models import AcModel
from platform_server.apps.hvac.prediction_modes import require_startup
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
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
    model_matches_configuration,
)
from platform_server.apps.hvac.services.ac_startup_frames import (
    is_plausible_celsius,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.startup_assessment import cold_start_assessment

# 摄氏读数的指标：越出可信区间按缺测处理，与训练、实时读数同一口径
_CELSIUS_METRICS = frozenset(
    metric.key
    for metric in RAW_MINUTE_METRICS
    if metric.group == GROUP_TEMPERATURE
)
_WORKFLOW_RECOMMEND_TIMEOUT_S = 10.0


@dataclass(frozen=True)
class PredictResult:
    """一次试算的结果。"""

    p10: float
    p50: float
    p90: float
    instant_probability: float
    is_in_serving_sets: bool
    # 答话的是这个组合的专属子模型，还是房间共用模型在兜底
    is_dedicated: bool
    trained_at: datetime
    timezone: str
    selection_model_id: uuid.UUID | None = None
    effective_at: datetime | None = None
    compliance: tuple[EffectiveComplianceOut, ...] = ()
    workflow_model_version_id: uuid.UUID | None = None


@dataclass(frozen=True)
class RecommendEntry:
    """推荐结果里一个组合的成绩。"""

    running_set: tuple[str, ...]
    set_key: str
    instant_probability: float
    p10: float
    p50: float
    p90: float
    is_dedicated: bool
    is_recommended: bool
    is_in_serving_sets: bool = True
    workflow_model_version_id: uuid.UUID | None = None


@dataclass(frozen=True)
class RecommendResult:
    """全部服务组合按「更快达标」排好序的推荐。"""

    entries: list[RecommendEntry]
    trained_at: datetime
    timezone: str
    selection_model_id: uuid.UUID | None = None
    effective_at: datetime | None = None
    compliance: tuple[EffectiveComplianceOut, ...] = ()


async def predict(
    session: AsyncSession,
    model_id: uuid.UUID,
    payload: PredictIn,
    *,
    timezone: str,
) -> PredictResult:
    """试算：读工件、算特征、出三分位。

    Args: session, model_id, payload, timezone（业务时区，取自配置）。
    """
    model, bundle = await _load_bundle(session, model_id, timezone=timezone)
    at = payload.at or utcnow()
    payload = payload.model_copy(update={"at": at})
    running = sorted(set(payload.running_set))
    unknown = [item for item in running if item not in bundle.serials]
    if unknown:
        raise ModelConfigInvalid(
            f"组合里有模型不认识的机组：{'、'.join(unknown)}"
        )
    found = score_set(bundle, running, payload=payload)
    if model.trained_at is None:  # pragma: no cover - _load_bundle 已挡
        raise ModelNotReady("模型还没有一次成功的训练，先训练再试算")
    return PredictResult(
        p10=found.p10,
        p50=found.p50,
        p90=found.p90,
        instant_probability=found.instant_probability,
        is_in_serving_sets=set_key(running)
        in {set_key(serving) for serving in model.serving_sets},
        is_dedicated=found.is_dedicated,
        trained_at=model.trained_at,
        effective_at=at,
        compliance=tuple(effective_compliance(bundle.units, at, timezone)),
        timezone=timezone,
    )


async def _load_bundle(
    session: AsyncSession, model_id: uuid.UUID, *, timezone: str
) -> tuple[AcModel, ModelBundle]:
    """取模型与过完护栏的工件；没训过或工件不可用都在这里拒绝。

    Args: session, model_id。
    """
    model = await ac_model_service.get_model(session, model_id)
    require_startup(model.prediction_mode)
    stored = await ac_model_artifact_crud.get(session, model_id)
    if stored is None or model.trained_at is None:
        raise ModelNotReady("模型还没有一次成功的训练，先训练再试算")
    try:
        bundle = load(
            stored.payload,
            digest=stored.digest,
            format_version=stored.format_version,
            trained_sklearn_version=stored.sklearn_version,
        )
    except ArtifactRejected as error:
        raise ModelArtifactUnusable(str(error)) from error
    configuration = await load_configuration(
        session, model.room_id, timezone=timezone, rules=ExtractionRules()
    )
    if not model_matches_configuration(model, configuration):
        raise ModelNotReady(
            "季节、达标范围或数据配置已变更，请先重算开机事件并重训模型"
        )
    return model, bundle


def score_set(
    bundle: ModelBundle,
    running: list[str],
    *,
    payload: PredictIn | RecommendIn,
) -> RecommendEntry:
    """一个组合在给定起始条件下的成绩（推荐标位由调用方定）。

    ⚠ 按工件自己的机组清单拼行，不按房间当前清单：房间变动不改老工件的列。
    Args: bundle, running（已排序去重）, payload。
    """
    conditions = _conditions_of(payload, running)
    if not cold_start_assessment(bundle.units, bundle.timezone).allows(
        conditions.started_at
    ):
        raise ModelNotReady("这个房间当前季节没有有效达标条件")
    row = build_row(
        conditions,
        units=bundle.units,
        timezone=bundle.timezone,
    )
    known = instant_compliance(
        conditions, units=bundle.units, timezone=bundle.timezone
    )
    pair, is_dedicated = bundle.pair_for(
        set_key(running), known_compliance=known
    )
    if not pair.supports_start(known):
        raise ModelArtifactUnusable(
            "模型没有非零时长训练样本，需确认当前已达标或补充样本后重训"
        )
    found = predict_mixture(pair, row, known_compliance=known)
    return RecommendEntry(
        running_set=tuple(running),
        set_key=set_key(running),
        instant_probability=found.instant_probability,
        p10=found.p10,
        p50=found.p50,
        p90=found.p90,
        is_dedicated=is_dedicated,
        is_recommended=False,
    )


def _conditions_of(
    payload: PredictIn | RecommendIn, running: list[str]
) -> StartConditions:
    """试算/推荐入参 → 起始条件。

    Args: payload, running（已排序去重）。
    """
    return StartConditions(
        started_at=payload.at or utcnow(),
        running_set=tuple(running),
        idle_minutes=payload.idle_minutes,
        readings={
            serial: _plausible(reading)
            for serial, reading in payload.readings.items()
        },
    )


def _plausible(reading: PredictReadingsIn) -> dict[str, float]:
    """一台机组的假想读数，越出可信区间的温度按缺测去掉。

    ⚠ 不去掉的话训练里从没见过的值会被照常打分；靠近 -265.5 还会让焓值公式
    除零或溢出成 500。
    Args: reading。
    """
    return {
        metric: value
        for metric, value in reading.model_dump(exclude_none=True).items()
        if metric not in _CELSIUS_METRICS or is_plausible_celsius(value)
    }
