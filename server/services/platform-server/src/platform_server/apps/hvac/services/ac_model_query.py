"""模型面的读侧：对外模型的组装与折外预测的游标翻页。"""

import uuid
from collections.abc import Mapping
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import Page, PageParams
from platform_server.apps.hvac.crud import ac_model_prediction_crud
from platform_server.apps.hvac.modeling.features import FEATURE_VERSION
from platform_server.apps.hvac.modeling.gating import reliability
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPrediction,
    Room,
    Workshop,
)
from platform_server.apps.hvac.prediction_modes import (
    effective_mode,
    includes_startup,
)
from platform_server.apps.hvac.schemas import (
    AcModelOut,
    ErrorStatsOut,
    MetricsBlockOut,
    ModelMetricsOut,
    ModelPredictionOut,
)
from platform_server.apps.hvac.schemas.common import RoomRef, WorkshopRef
from platform_server.apps.hvac.services import ac_model_service
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configurations,
    model_matches_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules


def to_model_out(
    model: AcModel,
    room: Room,
    workshop: Workshop,
    *,
    is_batch_stale: bool,
) -> AcModelOut:
    """将模型实体组装为对外响应对象。

    Args: model, room, workshop, is_batch_stale。
    """
    return AcModelOut(
        id=model.id,
        name=model.name,
        description=model.description,
        room=RoomRef(id=room.id, name=room.name),
        workshop=WorkshopRef(id=workshop.id, name=workshop.name),
        prediction_mode=effective_mode(model.prediction_mode),
        serving_sets=[list(item) for item in model.serving_sets],
        half_life_days=model.half_life_days,
        status=model.status,
        error=model.error,
        training_pipeline_id=model.training_pipeline_id,
        workflow_run_id=model.workflow_run_id,
        feature_version=model.feature_version,
        trained_at=model.trained_at,
        sample_count=model.sample_count,
        window_start=model.window_start,
        window_end=model.window_end,
        precomputed_batch_id=model.precomputed_batch_id,
        metrics=_metrics_out(model.metrics),
        is_batch_stale=is_batch_stale,
        is_feature_stale=(
            model.feature_version is not None
            and model.feature_version != FEATURE_VERSION
        ),
        created_by=model.created_by,
        created_at=model.created_at,
        updated_at=model.updated_at,
    )


async def stale_flags(
    session: AsyncSession,
    models: list[AcModel],
    *,
    timezone: str,
    configurations: Mapping[uuid.UUID, RoomConfiguration] | None = None,
) -> dict[uuid.UUID, bool]:
    """计算一批模型的数据过期标记。

    Args: session, models, timezone, configurations。
    """
    found = {model.id: False for model in models}
    startup = [
        model for model in models if includes_startup(model.prediction_mode)
    ]
    if not startup:
        return found
    room_ids = list({model.room_id for model in startup})
    batches = await ac_model_service.current_batch_identities(session, room_ids)
    found.update(ac_model_service.batch_stale_map(startup, batches))
    trained = [model for model in startup if model.trained_at is not None]
    if not trained:
        return found
    trained_room_ids = list({model.room_id for model in trained})
    missing_room_ids = (
        trained_room_ids
        if configurations is None
        else [
            room_id
            for room_id in trained_room_ids
            if room_id not in configurations
        ]
    )
    loaded = (
        await load_configurations(
            session,
            missing_room_ids,
            timezone=timezone,
            rules=ExtractionRules(),
        )
        if missing_room_ids
        else {}
    )
    current = loaded if configurations is None else {**configurations, **loaded}
    for model in trained:
        found[model.id] = found[model.id] or not model_matches_configuration(
            model, current[model.room_id]
        )
    return found


async def prediction_page(
    session: AsyncSession,
    *,
    model_id: uuid.UUID,
    running_set: tuple[str, ...] | None,
    params: PageParams,
) -> Page[ModelPredictionOut]:
    """按页查询模型的折外预测记录，可按开机组合过滤。

    Args: session, model_id, running_set, params。
    """
    serials = list(running_set) if running_set else None
    rows = await ac_model_prediction_crud.page(
        session,
        model_id=model_id,
        running_set=serials,
        offset=params.offset,
        limit=params.size,
    )
    total = await ac_model_prediction_crud.count_matching(
        session, model_id=model_id, running_set=serials
    )
    return Page[ModelPredictionOut](
        items=[_to_prediction(row) for row in rows],
        page=params.page,
        size=params.size,
        total=total,
    )


def _to_prediction(row: AcModelPrediction) -> ModelPredictionOut:
    """将折外预测记录转换为对外响应对象。Args: row。"""
    return ModelPredictionOut(
        started_at=row.started_at,
        running_set=list(row.running_set),
        actual_minutes=row.actual_minutes,
        p10=row.p10,
        p50=row.p50,
        p90=row.p90,
        fold=row.fold,
    )


def _metrics_out(stored: dict[str, object] | None) -> ModelMetricsOut | None:
    """将存库评估结果转换为对外模型并计算可靠性分档。Args: stored。"""
    if stored is None:
        return None
    overall = _block_out(stored.get("overall"))
    if overall is None:
        return None
    by_set_raw = stored.get("by_set")
    by_set: dict[str, MetricsBlockOut | None] = {}
    if isinstance(by_set_raw, dict):
        for key, value in cast(dict[str, object], by_set_raw).items():
            by_set[key] = _block_out(value)
    return ModelMetricsOut(overall=overall, by_set=by_set)


def _block_out(raw: object) -> MetricsBlockOut | None:
    """将单个指标块转换为对外模型，无效输入返回空值。Args: raw。"""
    if not isinstance(raw, dict):
        return None
    values = cast(dict[str, object], raw)
    try:
        base = _stats_of(values)
        zero_count = values.get("zero_count")
        return MetricsBlockOut(
            count=base.count,
            mae=base.mae,
            medae=base.medae,
            rmse=base.rmse,
            coverage=base.coverage,
            mean_width=base.mean_width,
            r2=base.r2,
            reliability=base.reliability,
            hot=_hot_out(values.get("hot")),
            zero_count=(
                int(zero_count) if isinstance(zero_count, int) else None
            ),
            zero_hit_rate=_number_of(values.get("zero_hit_rate")),
            hot_hit_rate=_number_of(values.get("hot_hit_rate")),
        )
    except (KeyError, TypeError, ValueError):
        return None


def _hot_out(raw: object) -> ErrorStatsOut | None:
    """将热行误差统计转换为对外模型，缺失时返回空值。Args: raw。"""
    if not isinstance(raw, dict):
        return None
    try:
        return _stats_of(cast(dict[str, object], raw))
    except (KeyError, TypeError, ValueError):
        return None


def _stats_of(values: dict[str, object]) -> ErrorStatsOut:
    """解析误差统计并计算可靠性分档。Args: values。"""
    mean_width = float(cast(float, values["mean_width"]))
    return ErrorStatsOut(
        count=int(cast(int, values["count"])),
        mae=float(cast(float, values["mae"])),
        medae=float(cast(float, values["medae"])),
        rmse=float(cast(float, values["rmse"])),
        coverage=float(cast(float, values["coverage"])),
        mean_width=mean_width,
        r2=_number_of(values.get("r2")),
        reliability=reliability(mean_width),
    )


def _number_of(raw: object) -> float | None:
    """解析可选数值字段，缺失或非数值时返回空值。Args: raw。"""
    if isinstance(raw, (int, float)):
        return float(raw)
    return None
