"""工作流训练任务调度与训练产物应用服务。"""

import asyncio
import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from lib.stream import StreamGroup, StreamLike
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.errors import ModelConfigInvalid
from platform_server.apps.hvac.model_statuses import MODEL_STATUS_TRAINING
from platform_server.apps.hvac.models import AcTrainingSchedule
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    sync_all_room_model_histories,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import adopt_version
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.hvac_training_run import (
    frozen_batch,
    start_hvac_run,
    startup_batch,
    trained_version_id,
    training_source,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.run_service import RunContext


@dataclass(frozen=True)
class WorkflowTrainer:
    """触发、跟踪并应用空调工作流训练任务的执行器。"""

    database: Sessions
    stream: StreamLike
    target: StreamGroup

    async def prepare(self, message: TrainMessage) -> uuid.UUID | None:
        """启动或恢复同一次训练派发，并等待分析模型封存。Args: message。"""
        async with self.database.session() as session:
            run_id, batch_id = await self.start(session, message)
        if run_id is None:
            return batch_id
        while True:
            async with self.database.session() as session:
                if await trained_version_id(session, run_id):
                    return batch_id
            await asyncio.sleep(1)

    async def train(self, message: TrainMessage, timezone: str) -> None:
        """等待训练产物并按派发身份应用结果。Args: message, timezone。"""
        await self.prepare(message)
        async with self.database.session() as session:
            model = await ac_model_crud.lock(session, message.model_id)
            if (
                model is None
                or model.training_dispatch_id != message.dispatch_id
            ):
                return
            if (
                not model.workflow_run_id
                or model.workflow_dispatch_id != message.dispatch_id
            ):
                raise ModelConfigInvalid("工作流训练未关联本次运行")
            version = await trained_version_id(session, model.workflow_run_id)
            if version is None:
                raise ModelConfigInvalid("本次运行没有生成模型版本")
            rule = await session.get(AcTrainingSchedule, model.id)
            if (
                rule
                and rule.last_dispatch_id == message.dispatch_id
                and model.trained_at
            ):
                rule.last_status = "retained"
                rule.last_reason = "候选工作流版本已生成，请比较本次评估后采用"
                model.status = "ready"
                model.error = None
                return
            configuration = await load_configuration(
                session,
                model.room_id,
                timezone=timezone,
                rules=ExtractionRules(),
                should_lock_units=True,
            )
            await adopt_version(
                session, model, version, configuration, model.created_by
            )
            await session.flush()
            await sync_all_room_model_histories(
                session,
                model.room_id,
                actor=model.created_by,
                timezone=timezone,
                configuration=configuration,
            )
            if rule and rule.last_dispatch_id == message.dispatch_id:
                rule.last_status = "initialized"

    async def start(
        self, session: AsyncSession, message: TrainMessage
    ) -> tuple[uuid.UUID | None, uuid.UUID | None]:
        """为本次派发登记唯一运行和训练批次。Args: session, message。"""
        model = await ac_model_crud.lock(session, message.model_id)
        if model is None or model.training_dispatch_id != message.dispatch_id:
            return None, message.precomputed_batch_id
        if model.training_pipeline_id is None:
            raise ModelConfigInvalid("未绑定训练工作流")
        if (
            model.workflow_dispatch_id == message.dispatch_id
            and model.workflow_run_id
        ):
            return model.workflow_run_id, await frozen_batch(
                session, model.workflow_run_id, model.room_id
            )
        source = await training_source(
            session, model.training_pipeline_id, model.room_id
        )
        batch_id = startup_batch(source)
        if (
            message.precomputed_batch_id is not None
            and batch_id != message.precomputed_batch_id
        ):
            raise ModelConfigInvalid("工作流训练与房间训练须选择同一开机批次")
        context = RunContext(
            Actor(user_id="hvac-training", name="空调工作流训练"),
            self.stream,
            self.target,
            utcnow(),
            can_read_hvac=True,
        )
        run_id = await start_hvac_run(
            session, model.training_pipeline_id, context
        )
        model.workflow_run_id = run_id
        model.workflow_dispatch_id = message.dispatch_id
        model.status = MODEL_STATUS_TRAINING
        return run_id, batch_id
