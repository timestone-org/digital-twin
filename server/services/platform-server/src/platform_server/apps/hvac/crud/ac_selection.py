"""读取单机策略和已完成事件，按策略和采样时刻幂等保存两份预测。"""

import uuid
from datetime import datetime, timedelta

from sqlalchemy import delete, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.models import (
    AcModel,
    AcSelectionForecast,
    AcSelectionPolicy,
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupExclusion,
)
from platform_server.apps.hvac.models.workflow_binding import AcWorkflowBinding
from platform_server.apps.hvac.startups import OUTCOME_USABLE

HISTORY_WINDOW = timedelta(days=90)
type Comparison = tuple[float, float, float]


async def policy_for(
    session: AsyncSession, model_id: uuid.UUID
) -> AcSelectionPolicy | None:
    """按正式预测配置查找策略。

    Args: session, model_id。
    """
    return await session.scalar(
        select(AcSelectionPolicy).where(
            AcSelectionPolicy.model_id == model_id,
            AcSelectionPolicy.is_enabled.is_(True),
        )
    )


async def is_candidate(session: AsyncSession, model_id: uuid.UUID) -> bool:
    """判断模型是否仍被择模策略引用。Args: session, model_id。"""
    p = AcSelectionPolicy
    return bool(
        await session.scalar(
            select(
                select(p.id)
                .where(or_(p.balanced_id == model_id, p.recent_id == model_id))
                .exists()
            )
        )
    )


async def candidates_match(session: AsyncSession, p: AcSelectionPolicy) -> bool:
    """核对同房间、组合、工件时间和冻结版本。

    Args: session, p。
    """
    owner = await session.get(AcModel, p.model_id)
    if owner is None or owner.serving_sets != [[p.serial]]:
        return False
    rows = (
        await session.execute(
            select(
                AcModel.id,
                AcModel.trained_at,
                AcWorkflowBinding.model_version_id,
                AcWorkflowBinding.serial,
            )
            .join(AcWorkflowBinding, AcWorkflowBinding.model_id == AcModel.id)
            .where(
                AcModel.id.in_([p.balanced_id, p.recent_id]),
                AcModel.room_id == owner.room_id,
                AcModel.status == "ready",
                AcModel.serving_sets == [[p.serial]],
                AcWorkflowBinding.kind == "hvac_startup",
            )
        )
    ).all()
    return {(m, t, v, serial) for m, t, v, serial in rows} == {
        (p.balanced_id, p.balanced_trained_at, p.balanced_version, ""),
        (p.recent_id, p.recent_trained_at, p.recent_version, ""),
    }


async def completed_pairs(
    session: AsyncSession, p: AcSelectionPolicy, at: datetime
) -> list[Comparison]:
    """按当前可用标签筛取预测前已完成且未排除的配对观测。

    Args: session, p, at。
    """
    e = AcStartupEpisode
    f = AcSelectionForecast
    excluded = (
        select(AcStartupExclusion.id)
        .where(
            AcStartupExclusion.room_id == e.room_id,
            AcStartupExclusion.started_at == e.started_at,
        )
        .exists()
    )
    query = (
        select(e.duration_minutes, f.balanced, f.recent, e.readings)
        .select_from(f)
        .join(e, e.started_at == f.sampled_at)
        .join(AcStartupBatch, AcStartupBatch.id == e.batch_id)
        .join(AcModel, AcModel.room_id == e.room_id)
        .where(
            AcModel.id == p.model_id,
            f.policy_id == p.id,
            AcStartupBatch.is_current.is_(True),
            AcStartupBatch.params_fingerprint == p.fingerprint,
            e.outcome == OUTCOME_USABLE,
            e.duration_minutes.between(1, 60),
            e.running_set == [p.serial],
            e.started_at >= at - HISTORY_WINDOW,
            e.complied_at < at,
            ~excluded,
            or_(f.source == "replay", f.recorded_at < e.complied_at),
        )
    )
    pairs: list[Comparison] = []
    for actual, balanced, recent, readings in (
        await session.execute(query)
    ).all():
        values = readings.get(p.serial, {})
        if actual is not None and qualifies(
            p,
            values.get("workshop_temp_avg"),
            values.get("workshop_humidity_avg"),
        ):
            pairs.append((float(actual), balanced, recent))
    return pairs


def qualifies(
    p: AcSelectionPolicy, temp: float | None, humidity: float | None
) -> bool:
    """温度达标且湿度低于下限至少两个百分点。

    Args: p, temp, humidity。
    """
    return (
        temp is not None
        and humidity is not None
        and p.min_temp <= temp <= p.max_temp
        and 0 <= humidity <= p.humidity_limit - 2
    )


async def record(
    session: AsyncSession,
    p: AcSelectionPolicy,
    sample: datetime,
    captured: datetime,
    values: tuple[float, float],
) -> None:
    """同一真实采样只保留首次预测。

    Args: session, p, sample, captured, values。
    """
    f = AcSelectionForecast
    await session.execute(
        delete(f).where(
            f.policy_id == p.id,
            f.source == "observed",
            f.sampled_at < captured - HISTORY_WINDOW,
        )
    )
    await session.execute(
        insert(f)
        .values(
            policy_id=p.id,
            sampled_at=sample,
            recorded_at=captured,
            source="observed",
            balanced=values[0],
            recent=values[1],
        )
        .on_conflict_do_nothing(index_elements=[f.policy_id, f.sampled_at])
    )
