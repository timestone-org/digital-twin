"""为正式配置复用候选的完整内置区间与工作流，并收集现场配对预测。"""

import asyncio
import uuid
from dataclasses import replace
from datetime import datetime, timedelta

from sqlalchemy.exc import SQLAlchemyError

from lib.errors import AppError
from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_selection
from platform_server.apps.hvac.schemas.ac_model import PredictIn, RecommendIn
from platform_server.apps.hvac.services import ac_model_predictor as predictor
from platform_server.apps.hvac.services.ac_selection import Selection, decide
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions

_logger = get_logger("platform.hvac.ac_selected_prediction")


async def predict_with_workflow(
    sessions: Sessions,
    model_id: uuid.UUID,
    payload: PredictIn,
    *,
    timezone: str,
    inference: WorkflowInference | None,
) -> predictor.PredictResult:
    """试算采用与正式推荐相同的选择条件。

    Args: sessions, model_id, payload, timezone, inference。
    """
    at = payload.at or utcnow()
    payload = payload.model_copy(update={"at": at})
    choice = await decide(sessions, model_id, at, payload.readings)
    if choice and payload.running_set == [choice.policy.serial]:
        try:
            found = await predictor.predict_with_workflow(
                sessions,
                choice.model_id,
                payload,
                timezone=timezone,
                inference=inference,
            )
            return replace(found, selection_model_id=choice.model_id)
        except AppError as error:
            _logger.warning(
                "hvac_selection_fallback",
                "候选预测不可用，使用原模型",
                reason=error.code,
                model_id=str(model_id),
            )
    return await predictor.predict_with_workflow(
        sessions, model_id, payload, timezone=timezone, inference=inference
    )


async def recommend_with_workflow(
    sessions: Sessions,
    model_id: uuid.UUID,
    payload: RecommendIn,
    *,
    timezone: str,
    inference: WorkflowInference | None,
) -> predictor.RecommendResult:
    """使用完整候选配置执行推荐。

    Args: sessions, model_id, payload, timezone, inference。
    """
    return await selected_recommend(
        sessions, model_id, payload, (timezone, inference), None
    )


async def selected_recommend(
    sessions: Sessions,
    model_id: uuid.UUID,
    payload: RecommendIn,
    runtime: tuple[str, WorkflowInference | None],
    sampled_at: datetime | None,
) -> predictor.RecommendResult:
    """发布时仅对真实采样保留配对预测。

    Args: sessions, model_id, payload, runtime, sampled_at。
    """
    timezone, inference = runtime
    at = payload.at or utcnow()
    payload = payload.model_copy(update={"at": at})
    decision_at = _decision_at(sampled_at, at)
    choice = await decide(sessions, model_id, decision_at, payload.readings)
    if choice:
        payload = payload.model_copy(update={"at": decision_at})
        try:
            result = await predictor.recommend_with_workflow(
                sessions,
                choice.model_id,
                payload,
                timezone=timezone,
                inference=inference,
            )
        except AppError as error:
            _logger.warning(
                "hvac_selection_fallback",
                "候选推荐不可用，使用原模型",
                reason=error.code,
                model_id=str(model_id),
            )
        else:
            if sampled_at and choice.is_acute and inference:
                await _shadow(
                    sessions,
                    choice,
                    payload,
                    (timezone, inference),
                    (sampled_at, result),
                )
            return replace(result, selection_model_id=choice.model_id)
    return await predictor.recommend_with_workflow(
        sessions, model_id, payload, timezone=timezone, inference=inference
    )


async def _shadow(
    sessions: Sessions,
    choice: Selection,
    payload: RecommendIn,
    runtime: tuple[str, WorkflowInference],
    observation: tuple[datetime, predictor.RecommendResult],
) -> None:
    sample, selected = observation
    now = utcnow()
    if not timedelta(0) <= now - sample <= timedelta(minutes=2):
        return
    policy = choice.policy
    if sample < max(policy.balanced_trained_at, policy.recent_trained_at):
        return
    other_id = (
        policy.balanced_id if choice.should_use_recent else policy.recent_id
    )
    try:
        async with asyncio.timeout(4):
            other = await predictor.recommend_with_workflow(
                sessions,
                other_id,
                payload,
                timezone=runtime[0],
                inference=runtime[1],
            )
        first = next(
            r.p50 for r in selected.entries if r.set_key == policy.serial
        )
        second = next(
            r.p50 for r in other.entries if r.set_key == policy.serial
        )
        values = (
            (second, first) if choice.should_use_recent else (first, second)
        )
        async with sessions.session() as session:
            if await ac_selection.candidates_match(session, policy):
                await ac_selection.record(
                    session, policy, sample, utcnow(), values
                )
    except (AppError, SQLAlchemyError, TimeoutError, StopIteration) as error:
        _logger.warning(
            "hvac_shadow_pair_unavailable",
            "本次配对预测未记录",
            model_id=str(policy.model_id),
            reason=type(error).__name__,
        )


def _decision_at(sampled_at: datetime | None, at: datetime) -> datetime:
    return (
        sampled_at
        if sampled_at
        and timedelta(0) <= at - sampled_at <= timedelta(minutes=2)
        else at
    )
