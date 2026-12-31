"""空调业务模块的依赖注入与装配入口。"""

from dataclasses import dataclass, replace
from typing import Annotated

from fastapi import BackgroundTasks, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.hvac.catalog import AC_MANAGE
from platform_server.apps.hvac.services.ac_dispatch import (
    SHARD,
    SHUTDOWN_SHARD,
    TRAINING,
    AcDispatchWorker,
)
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_model_service import (
    dispatch_training,
)
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_backfill import (
    AcShutdownPredictionBackfillWorker,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownExtractionRules,
)
from platform_server.apps.hvac.services.ac_shutdown_service import (
    dispatch_shutdown_shards,
)
from platform_server.apps.hvac.services.ac_shutdown_worker import (
    ShutdownShardConsumer,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
)
from platform_server.apps.hvac.services.ac_startup_prediction_backfill import (
    AcPredictionBackfillWorker,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_service import (
    ShardDispatch,
    dispatch_shards,
)
from platform_server.apps.hvac.services.ac_startup_worker import ConsumerOptions
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.container import Container
from platform_server.deps import (
    WriteGate,
    get_caller,
    get_container,
    get_idempotency_key,
    get_object_store,
    get_session,
    require,
)
from platform_server.opcua import NodeWriter

__all__ = [
    "Dispatcher",
    "WriteGate",
    "get_ac_source_reader",
    "get_caller",
    "get_container",
    "get_dispatcher",
    "get_manage_gate",
    "get_node_writer",
    "get_publish_gate",
    "get_session",
    "get_sessions",
    "require",
]


@dataclass(frozen=True)
class Dispatcher:
    """封装提交后的分片与训练任务后台投递能力。"""

    stream: StreamLike
    target: StreamGroup
    model_target: StreamGroup
    database: Sessions
    tasks: BackgroundTasks
    shutdown_target: StreamGroup | None = None

    def after_commit(self, plan: ShardDispatch) -> None:
        """注册提交后的分片任务投递。

        Args: plan。
        """
        self.tasks.add_task(
            dispatch_shards,
            self.stream,
            self.database,
            target=self.target,
            plan=plan,
        )

    def after_commit_shutdown(self, plan: ShardDispatch) -> None:
        """排一次提交后的关机分片投递。Args: plan。"""
        self.tasks.add_task(
            dispatch_shutdown_shards,
            self.stream,
            self.database,
            target=self.shutdown_target or self.target,
            plan=plan,
        )

    def after_commit_training(self, message: TrainMessage) -> None:
        """注册提交后的训练任务投递。

        Args: message。
        """
        self.tasks.add_task(
            dispatch_training,
            self.stream,
            self.database,
            target=self.model_target,
            message=message,
        )


def get_sessions(
    container: Annotated[Container, Depends(get_container)],
) -> Sessions:
    """获取短事务会话工厂。

    Args: container。
    """
    return container.database


def get_dispatcher(
    container: Annotated[Container, Depends(get_container)],
    tasks: BackgroundTasks,
    sessions: Annotated[Sessions, Depends(get_sessions)],
) -> Dispatcher:
    """创建提交后的任务投递器。

    Args: container, tasks, sessions。
    """
    settings = container.settings
    return Dispatcher(
        stream=container.stream,
        target=StreamGroup(
            stream=settings.acstartup_stream,
            group=settings.acstartup_group,
            consumer=settings.app_instance,
        ),
        model_target=StreamGroup(
            stream=settings.acmodel_stream,
            group=settings.acmodel_group,
            consumer=settings.app_instance,
        ),
        database=sessions,
        tasks=tasks,
        shutdown_target=StreamGroup(
            stream=settings.acshutdown_stream,
            group=settings.acshutdown_group,
            consumer=settings.app_instance,
        ),
    )


def get_ac_source_reader(
    container: Annotated[Container, Depends(get_container)],
) -> AcSourceReader:
    """获取外部只读数据源读取器。

    Args: container。
    """
    return AcSourceReader(
        source=container.ac_source,
        timezone=container.settings.acsource_timezone,
        live_lookback_minutes=container.settings.acsource_live_lookback_minutes,
    )


def get_workflow_inference(
    container: Annotated[Container, Depends(get_container)],
    store: Annotated[ObjectStore, Depends(get_object_store)],
    reader: Annotated[AcSourceReader, Depends(get_ac_source_reader)],
) -> WorkflowInference:
    """获取工作流推理服务。

    Args: container, store, reader。
    """
    return WorkflowInference(container.model_inference, store, reader)


def get_hvac_timezone(
    container: Annotated[Container, Depends(get_container)],
) -> str:
    """获取空调数据源时区配置。

    Args: container。
    """
    return container.settings.acsource_timezone


def get_node_writer(
    container: Annotated[Container, Depends(get_container)],
) -> NodeWriter:
    """获取设备点位下发器。

    Args: container。
    """
    return container.nodes


def get_manage_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(AC_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构造管理类长任务写操作上下文。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


def get_publish_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(AC_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteGate:
    """构造无请求级会话的预测下发写操作上下文。

    Args: container, caller, idempotency_key。
    """
    return WriteGate(
        idempotency=replace(
            container.idempotency, should_reserve_full_window=True
        ),
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=None,
    )


def build_ac_dispatcher(container: Container) -> AcDispatchWorker:
    """装配空调待投递任务的补投工作器。

    Args: container。
    """
    settings = container.settings
    return AcDispatchWorker(
        container.database,
        container.stream,
        {
            TRAINING: settings.acmodel_stream,
            SHARD: settings.acstartup_stream,
            SHUTDOWN_SHARD: settings.acshutdown_stream,
        },
    )


def build_shutdown_extraction_context(
    container: Container,
) -> ShutdownExtractionContext:
    """构造关机事件抽取共享上下文。Args: container。"""
    settings = container.settings
    reader = AcSourceReader(
        source=container.ac_source,
        timezone=settings.acsource_timezone,
        live_lookback_minutes=settings.acsource_live_lookback_minutes,
    )
    return ShutdownExtractionContext(
        reader=reader,
        rules=ShutdownExtractionRules(),
        max_rows=settings.acstartup_max_rows,
        inference=WorkflowInference(
            container.model_inference, container.object_store, reader
        ),
    )


def build_shutdown_consumer(container: Container) -> ShutdownShardConsumer:
    """按配置装出关机分片消费者。Args: container。"""
    settings = container.settings
    return ShutdownShardConsumer(
        database=container.database,
        stream=container.stream,
        context=build_shutdown_extraction_context(container),
        options=ConsumerOptions(
            target=StreamGroup(
                stream=settings.acshutdown_stream,
                group=settings.acshutdown_group,
                consumer=settings.app_instance,
            ),
            prefetch=settings.acstartup_prefetch,
            block_ms=settings.acstartup_block_ms,
            claim_idle_ms=settings.acstartup_claim_idle_ms,
            shard_timeout_s=settings.acstartup_shard_timeout_s,
        ),
    )


def build_shutdown_prediction_backfill_worker(
    container: Container,
) -> AcShutdownPredictionBackfillWorker:
    """构造历史关机预测补全消费者。Args: container。"""
    settings = container.settings
    reader = AcSourceReader(
        source=container.ac_source,
        timezone=settings.acsource_timezone,
        live_lookback_minutes=settings.acsource_live_lookback_minutes,
    )
    return AcShutdownPredictionBackfillWorker(
        sessions=container.database,
        timezone=settings.acsource_timezone,
        inference=WorkflowInference(
            container.model_inference, container.object_store, reader
        ),
    )


def build_extraction_context(container: Container) -> ExtractionContext:
    """构造开机事件抽取共享上下文。Args: container。"""
    settings = container.settings
    reader = AcSourceReader(
        source=container.ac_source,
        timezone=settings.acsource_timezone,
        live_lookback_minutes=settings.acsource_live_lookback_minutes,
    )
    return ExtractionContext(
        reader=reader,
        rules=ExtractionRules(),
        max_rows=settings.acstartup_max_rows,
        inference=WorkflowInference(
            container.model_inference, container.object_store, reader
        ),
    )


def build_prediction_backfill_worker(
    container: Container,
) -> AcPredictionBackfillWorker:
    """构造历史开机预测补全消费者。Args: container。"""
    settings = container.settings
    reader = AcSourceReader(
        source=container.ac_source,
        timezone=settings.acsource_timezone,
        live_lookback_minutes=settings.acsource_live_lookback_minutes,
    )
    return AcPredictionBackfillWorker(
        sessions=container.database,
        reader=reader,
        inference=WorkflowInference(
            container.model_inference, container.object_store, reader
        ),
    )
