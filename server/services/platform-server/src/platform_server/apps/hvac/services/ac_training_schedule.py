"""空调自动重训计划的读写及到期训练任务认领服务。"""

import asyncio
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import bind_log_context, get_logger, reset_log_context
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_model_crud, ac_training_schedule
from platform_server.apps.hvac.errors import (
    ModelConfigInvalid,
    ModelNotFound,
    TimeRangeInvalid,
    TrainingScheduleChanged,
)
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_QUEUED,
    MODEL_STATUS_TRAINING,
)
from platform_server.apps.hvac.models import AcModel, AcTrainingSchedule
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    AcTrainingScheduleIn,
    AcTrainingScheduleOut,
)
from platform_server.apps.hvac.services.ac_model_service import stage_training
from platform_server.apps.hvac.services.sessions import Sessions

_logger = get_logger("platform.hvac.ac_training_schedule")
_BATCH_SIZE = 20  # 单批认领的到期模型数量上限
_POLL_SECONDS = 15  # 定时认领轮询间隔秒数


async def get_schedule(
    session: AsyncSession, model_id: uuid.UUID
) -> AcTrainingScheduleOut:
    """读取模型的自动重训计划或默认配置。Args: session, model_id。"""
    if await ac_model_crud.get(session, model_id) is None:
        raise ModelNotFound("模型不存在")
    rule = await session.get(AcTrainingSchedule, model_id)
    return (
        AcTrainingScheduleOut.model_validate(rule)
        if rule
        else AcTrainingScheduleOut()
    )


async def save_schedule(
    session: AsyncSession,
    model_id: uuid.UUID,
    payload: AcTrainingScheduleIn,
    *,
    check_workflow_permission: Callable[[], None] | None = None,
) -> AcTrainingScheduleOut:
    """校验修订并保存模型的自动重训计划。

    Args: session, model_id, payload, check_workflow_permission。
    """
    model = await ac_model_crud.lock(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    if payload.is_enabled:
        if model.training_pipeline_id:
            if check_workflow_permission is not None:
                check_workflow_permission()
        else:
            raise ModelConfigInvalid("请先绑定训练工作流，再开启自动重训")
    rule = await session.get(AcTrainingSchedule, model_id)
    revision = rule.revision if rule else 0
    if revision != payload.expected_revision:
        raise TrainingScheduleChanged("自动重训计划已更新，请刷新后再保存")
    next_run_at = _first_run(rule, payload, utcnow())
    if rule is None:
        rule = AcTrainingSchedule(model_id=model_id)
        session.add(rule)
    rule.is_enabled = payload.is_enabled
    rule.interval_minutes = payload.interval_minutes
    rule.revision = revision + 1
    rule.next_run_at = next_run_at
    await session.flush()
    return AcTrainingScheduleOut.model_validate(rule)


def _first_run(
    rule: AcTrainingSchedule | None,
    payload: AcTrainingScheduleIn,
    now: datetime,
) -> datetime | None:
    """计算启用自动重训后的首次执行时间。Args: rule, payload, now。"""
    if not payload.is_enabled:
        return None
    if payload.first_run_at is not None:
        if payload.first_run_at <= now:
            raise TimeRangeInvalid("首次自动重训时间必须晚于当前时刻")
        return payload.first_run_at
    if (
        rule
        and rule.is_enabled
        and rule.interval_minutes == payload.interval_minutes
    ):
        return rule.next_run_at
    return now + timedelta(minutes=payload.interval_minutes)


async def reserve_due(sessions: Sessions, now: datetime) -> int:
    """推进到期计划周期并生成待执行训练任务。Args: sessions, now。"""
    async with sessions.session() as session:
        models = await ac_training_schedule.lock_due(session, now, _BATCH_SIZE)
        count = 0
        for model in models:
            rule = await session.get(AcTrainingSchedule, model.id)
            if rule and _reserve_one(session, model, rule, now):
                count += 1
    return count


def _reserve_one(
    session: AsyncSession,
    model: AcModel,
    rule: AcTrainingSchedule,
    now: datetime,
) -> bool:
    """尝试推进单条到期计划并登记训练任务。Args: session, model, rule, now。"""
    due = rule.next_run_at
    if not rule.is_enabled or due is None or due > now:
        return False
    period = timedelta(minutes=rule.interval_minutes)
    rule.next_run_at = due + (1 + (now - due) // period) * period
    if model.status in (MODEL_STATUS_QUEUED, MODEL_STATUS_TRAINING):
        return False
    if model.training_pipeline_id is None:
        rule.last_status = "retained"
        rule.last_reason = "未绑定训练工作流，请先采用工作流版本"
        return False
    model.status = MODEL_STATUS_QUEUED
    rule.last_dispatch_id = stage_training(session, model).dispatch_id
    rule.last_run_at = now
    rule.last_status = "queued"
    rule.last_reason = None
    rule.sample_count = None
    rule.incumbent_mae = None
    rule.candidate_mae = None
    return True


class AcTrainingScheduler:
    """定时认领到期自动重训计划的调度器。"""

    def __init__(self, sessions: Sessions) -> None:
        """初始化自动重训调度器。Args: sessions。"""
        self._sessions = sessions
        self._stop = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """停止认领新的到期规则。"""
        self._stop.set()

    async def drain(self, timeout_s: float) -> None:
        """在给定超时内等待当前认领周期结束。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "ac_training_schedule_drain_timeout", "定时训练认领尚未退出"
            )

    async def run(self) -> None:
        """持续按周期检查并认领到期自动重训规则。"""
        while not self._stop.is_set():
            await self._tick()
            try:
                async with asyncio.timeout(_POLL_SECONDS):
                    await self._stop.wait()
            except TimeoutError:
                continue

    async def _tick(self) -> None:
        """执行单次到期自动重训规则认领。"""
        self._idle.clear()
        token = bind_log_context(trace_id=uuid.uuid4().hex)
        try:
            async with asyncio.timeout(5):
                await reserve_due(self._sessions, utcnow())
        except Exception as error:
            _logger.warning(
                "ac_training_schedule_tick_failed",
                "定时训练认领失败",
                error=error,
            )
        finally:
            reset_log_context(token)
            self._idle.set()
