"""提供按历史同工况误差选择单机预测模型的判定与配对观测工具。"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import Exists, delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import dialect_name_of, json_equals, upsert_do_nothing
from platform_server.apps.hvac.models import (
    AcModel,
    AcSelectionForecast,
    AcSelectionPolicy,
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupExclusion,
)
from platform_server.apps.hvac.models.workflow_binding import AcWorkflowBinding
from platform_server.apps.hvac.schemas.ac_model import PredictReadingsIn
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import OUTCOME_USABLE

_MIN_PAIRS = 12  # 最少配对样本数
HISTORY_WINDOW = timedelta(days=90)  # 历史观测配对窗口
type Comparison = tuple[float, float, float]


@dataclass(frozen=True)
class Selection:
    """封装单次预测的模型选择策略与判定结果。"""

    policy: AcSelectionPolicy
    is_acute: bool
    should_use_recent: bool
    count: int

    @property
    def model_id(self) -> uuid.UUID:
        """返回本次判定选中的模型标识。"""
        return (
            self.policy.recent_id
            if self.should_use_recent
            else self.policy.balanced_id
        )


async def policy_for(
    session: AsyncSession, model_id: uuid.UUID
) -> AcSelectionPolicy | None:
    """查询指定模型当前启用的择模策略。

    Args: session, model_id。
    """
    return await session.scalar(
        select(AcSelectionPolicy).where(
            AcSelectionPolicy.model_id == model_id,
            AcSelectionPolicy.is_enabled.is_(True),
        )
    )


async def candidates_match(
    session: AsyncSession, policy: AcSelectionPolicy
) -> bool:
    """核验择模策略关联候选模型与冻结版本是否一致。

    Args: session, policy。
    """
    owner = await session.get(AcModel, policy.model_id)
    if owner is None or owner.serving_sets != [[policy.serial]]:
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
                AcModel.id.in_([policy.balanced_id, policy.recent_id]),
                AcModel.room_id == owner.room_id,
                AcModel.status == "ready",
                json_equals(
                    AcModel.serving_sets,
                    [[policy.serial]],
                    dialect_name=dialect_name_of(session),
                ),
                AcWorkflowBinding.kind == "hvac_startup",
            )
        )
    ).all()
    return {
        (candidate_id, trained_at, version_id, serial)
        for candidate_id, trained_at, version_id, serial in rows
    } == {
        (
            policy.balanced_id,
            policy.balanced_trained_at,
            policy.balanced_version,
            "",
        ),
        (policy.recent_id, policy.recent_trained_at, policy.recent_version, ""),
    }


def _excluded_event() -> Exists:
    """构造判断事件是否位于房间排除清单中的条件。"""
    return (
        select(AcStartupExclusion.id)
        .where(
            AcStartupExclusion.room_id == AcStartupEpisode.room_id,
            AcStartupExclusion.started_at == AcStartupEpisode.started_at,
        )
        .exists()
    )


async def completed_pairs(
    session: AsyncSession, policy: AcSelectionPolicy, at: datetime
) -> list[Comparison]:
    """筛选预测前已完成且未排除的配对观测记录。

    Args: session, policy, at。
    """
    episode = AcStartupEpisode
    forecast = AcSelectionForecast
    query = (
        select(
            episode.duration_minutes,
            forecast.balanced,
            forecast.recent,
            episode.readings,
        )
        .select_from(forecast)
        .join(episode, episode.started_at == forecast.sampled_at)
        .join(AcStartupBatch, AcStartupBatch.id == episode.batch_id)
        .join(AcModel, AcModel.room_id == episode.room_id)
        .where(
            AcModel.id == policy.model_id,
            forecast.policy_id == policy.id,
            AcStartupBatch.is_current.is_(True),
            AcStartupBatch.params_fingerprint == policy.fingerprint,
            episode.outcome == OUTCOME_USABLE,
            episode.duration_minutes.between(1, 60),
            episode.running_set == [policy.serial],
            episode.started_at >= at - HISTORY_WINDOW,
            episode.complied_at < at,
            ~_excluded_event(),
            or_(
                forecast.source == "replay",
                forecast.recorded_at < episode.complied_at,
            ),
        )
    )
    pairs: list[Comparison] = []
    for actual, balanced, recent, readings in (
        await session.execute(query)
    ).all():
        values = readings.get(policy.serial, {})
        if actual is not None and qualifies(
            policy,
            values.get("workshop_temp_avg"),
            values.get("workshop_humidity_avg"),
        ):
            pairs.append((float(actual), balanced, recent))
    return pairs


def qualifies(
    policy: AcSelectionPolicy, temperature: float | None, humidity: float | None
) -> bool:
    """判断温湿度读数是否满足择模观测准入条件。

    Args: policy, temperature, humidity。
    """
    return (
        temperature is not None
        and humidity is not None
        and policy.min_temp <= temperature <= policy.max_temp
        and 0 <= humidity <= policy.humidity_limit - 2
    )


async def record(
    session: AsyncSession,
    policy: AcSelectionPolicy,
    sample: datetime,
    captured: datetime,
    values: tuple[float, float],
) -> None:
    """保存指定采样时刻的首次候选模型预测观测。

    Args: session, policy, sample, captured, values。
    """
    forecast = AcSelectionForecast
    await session.execute(
        delete(forecast).where(
            forecast.policy_id == policy.id,
            forecast.source == "observed",
            forecast.sampled_at < captured - HISTORY_WINDOW,
        )
    )
    await upsert_do_nothing(
        session,
        forecast,
        {
            "policy_id": policy.id,
            "sampled_at": sample,
            "recorded_at": captured,
            "source": "observed",
            "balanced": values[0],
            "recent": values[1],
        },
        index_elements=[forecast.policy_id, forecast.sampled_at],
    )


def prefer_recent(pairs: list[Comparison]) -> bool:
    """依据配对误差判断是否优先采用近期模型。

    Args: pairs。
    """
    if len(pairs) < _MIN_PAIRS:
        return False
    ae = sum(
        abs(recent - y) - abs(balanced - y) for y, balanced, recent in pairs
    )
    se = sum(
        (recent - y) ** 2 - (balanced - y) ** 2 for y, balanced, recent in pairs
    )
    return ae < 0 and se <= 0


async def decide(
    sessions: Sessions,
    model_id: uuid.UUID,
    at: datetime,
    readings: dict[str, PredictReadingsIn],
) -> Selection | None:
    """针对给定时刻与读数决定采用的预测模型。

    Args: sessions, model_id, at, readings。
    """
    async with sessions.session() as session:
        policy = await policy_for(session, model_id)
        if policy is None or not await candidates_match(session, policy):
            return None
        unit = readings.get(policy.serial)
        is_acute = unit is not None and qualifies(
            policy, unit.workshop_temp_avg, unit.workshop_humidity_avg
        )
        pairs = await completed_pairs(session, policy, at) if is_acute else []
        return Selection(policy, is_acute, prefer_recent(pairs), len(pairs))
