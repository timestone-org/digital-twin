"""后台任务角色进程装配与生命周期编排。"""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol
from zoneinfo import ZoneInfo

from lib.lifespan import wait_for_termination
from lib.logging import configure_logging, get_logger
from lib.stream import StreamGroup
from platform_server.apps.assets.services.compress_runtime import (
    CompressorRuntime,
    resolve_compressor,
)
from platform_server.apps.assets.services.compress_worker import (
    CompressConsumer,
    CompressOptions,
    ModelCompressor,
)
from platform_server.apps.collect.services import SourceStateSource
from platform_server.apps.collect.services.point_index_worker import (
    PointIndexWorker,
)
from platform_server.apps.compressed_air.runtime import build_compressed_air
from platform_server.apps.dataset.services import register_provider
from platform_server.apps.dataset.services.collector import (
    CollectorContext,
    DatasetCollector,
)
from platform_server.apps.dataset.services.retention import (
    DatasetRetention,
    RetentionAnchor,
    RetentionContext,
)
from platform_server.apps.hvac.deps import (
    build_ac_dispatcher,
    build_extraction_context,
    build_prediction_backfill_worker,
    build_shutdown_consumer,
    build_shutdown_extraction_context,
    build_shutdown_prediction_backfill_worker,
)
from platform_server.apps.hvac.services.ac_daily_worker import (
    DailyConsumer,
    DailyConsumerOptions,
    DailyScheduler,
    SchedulerOptions,
)
from platform_server.apps.hvac.services.ac_model_worker import (
    TrainerOptions,
    TrainingConsumer,
)
from platform_server.apps.hvac.services.ac_publish_worker import (
    PublishLoop,
    PublishLoopOptions,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_worker import (
    ConsumerOptions,
    ShardConsumer,
)
from platform_server.apps.hvac.services.ac_training_schedule import (
    AcTrainingScheduler,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)
from platform_server.apps.modeling.services import (
    NodePool,
    RunConsumer,
    RunConsumerOptions,
)
from platform_server.apps.modeling.services.bdm_client import (
    configured_connection,
)
from platform_server.apps.modeling.services.model_provider import (
    ModelingAnalysisProvider,
)
from platform_server.apps.modeling.services.retention import (
    ModelingRetention,
    RetentionOptions,
)
from platform_server.apps.modeling.services.run_queue import (
    modeling_target,
    rules_target,
)
from platform_server.apps.modeling.services.schedule_worker import (
    ModelingScheduler,
)
from platform_server.apps.report.services.collect_source import CollectPorts
from platform_server.apps.report.services.scheduler import ReportScheduler
from platform_server.apps.report.services.worker import (
    ReportWorker,
    WordPool,
    WorkerOptions,
)
from platform_server.container import Container, build_container, tuned_worker
from platform_server.settings import Settings

_logger = get_logger("platform.worker")

_DAY_S = 86400.0  # 一天的秒数

Wait = Callable[[], Awaitable[None]]


class Consumer(Protocol):
    """后台消费循环协议。"""

    async def run(self) -> None:
        """启动消费循环。"""
        ...

    def stop(self) -> None:
        """停止接收新任务。"""
        ...

    async def drain(self, timeout_s: float) -> None:
        """等待在途任务在超时内完成。Args: timeout_s。"""
        ...


class LeaseHolder(Protocol):
    """持有单活租约的后台循环协议。"""

    async def release(self) -> None:
        """主动释放持有的租约。"""
        ...


@dataclass(frozen=True)
class WorkerRuntime:
    """后台任务角色运行时上下文。"""

    consumers: tuple[Consumer, ...]
    leaseholders: tuple[LeaseHolder, ...]
    container: Container
    wait: Wait


def build_consumer(container: Container) -> ShardConsumer:
    """装配开机事件分片消费者。Args: container。"""
    settings = container.settings
    return ShardConsumer(
        database=container.database,
        stream=container.stream,
        context=build_extraction_context(container),
        options=ConsumerOptions(
            target=StreamGroup(
                stream=settings.acstartup_stream,
                group=settings.acstartup_group,
                consumer=settings.app_instance,
            ),
            prefetch=settings.acstartup_prefetch,
            block_ms=settings.acstartup_block_ms,
            claim_idle_ms=settings.acstartup_claim_idle_ms,
            shard_timeout_s=settings.acstartup_shard_timeout_s,
        ),
    )


def build_model_compressor(
    container: Container, runtime: CompressorRuntime
) -> CompressConsumer:
    """装配三维模型压缩消费者。Args: container, runtime。"""
    settings = container.settings
    options = CompressOptions(
        target=StreamGroup(
            stream=settings.assetcompress_stream,
            group=settings.assetcompress_group,
            consumer=settings.app_instance,
        ),
        script=runtime.script,
        node=runtime.node,
        runtime=runtime,
    )
    return CompressConsumer(
        stream=container.stream,
        compressor=ModelCompressor(
            database=container.database,
            store=container.object_store,
            options=options,
        ),
        options=options,
    )


def build_trainer(container: Container) -> TrainingConsumer:
    """装配空调模型训练消费者。Args: container。"""
    settings = container.settings
    return TrainingConsumer(
        database=container.database,
        stream=container.stream,
        workflow_trainer=WorkflowTrainer(
            container.database, container.stream, modeling_target(settings)
        ),
        options=TrainerOptions(
            target=StreamGroup(
                stream=settings.acmodel_stream,
                group=settings.acmodel_group,
                consumer=settings.app_instance,
            ),
            prefetch=settings.acmodel_prefetch,
            block_ms=settings.acmodel_block_ms,
            claim_idle_ms=settings.acmodel_claim_idle_ms,
            train_timeout_s=settings.acmodel_train_timeout_s,
            timezone=settings.acsource_timezone,
        ),
    )


def build_modeling_runner(
    container: Container, *, pool: NodePool, is_rule_calculation: bool = False
) -> RunConsumer:
    """装配分析建模或规则计算消费者。

    Args: container, pool, is_rule_calculation。
    """
    settings = container.settings
    target = modeling_target(settings)
    if is_rule_calculation:
        target = rules_target(target)
    return RunConsumer(
        sessions=container.dataset_sessions(),
        stream=container.stream,
        pool=pool,
        options=RunConsumerOptions(
            store=container.object_store,
            target=target,
            prefetch=settings.modeling_prefetch,
            block_ms=settings.modeling_block_ms,
            claim_idle_ms=settings.modeling_claim_idle_ms,
            stale_after_s=settings.modeling_stale_minutes * 60,
            node_timeout_s=settings.modeling_node_timeout_s,
            business_zone=ZoneInfo(settings.dataset_bucket_timezone),
            keep_per_pipeline=settings.modeling_run_keep_per_pipeline,
            bdm_connection=configured_connection(settings),
            hvac_reader=AcSourceReader(
                source=container.ac_source,
                timezone=settings.acsource_timezone,
                live_lookback_minutes=settings.acsource_live_lookback_minutes,
            ),
        ),
    )


def build_modeling_retention(container: Container) -> ModelingRetention:
    """装配建模保留期清理循环。Args: container。"""
    settings = container.settings
    return ModelingRetention(
        sessions=container.database,
        store=container.object_store,
        lease=container.require_worker_leases().modeling_retention,
        options=RetentionOptions(
            keep_per_pipeline=settings.modeling_run_keep_per_pipeline,
            retention_days=settings.modeling_run_retention_days,
            stale_minutes=settings.modeling_stale_minutes,
            interval_s=_DAY_S,
        ),
    )


def build_modeling_scheduler(container: Container) -> ModelingScheduler:
    """装配建模定时调度循环。Args: container。"""
    return ModelingScheduler.from_settings(
        container.database,
        container.stream,
        container.settings,
        container.object_store,
    )


def build_publish_loop(container: Container) -> PublishLoop:
    """装配空调预测下发循环。Args: container。"""
    settings = container.settings
    reader = AcSourceReader(
        source=container.ac_source,
        timezone=settings.acsource_timezone,
        live_lookback_minutes=settings.acsource_live_lookback_minutes,
    )
    return PublishLoop(
        database=container.database,
        lease=container.require_worker_leases().ac_publish,
        reader=reader,
        nodes=container.nodes,
        options=PublishLoopOptions(
            interval_s=settings.acpublish_interval_s,
            budget_s=settings.acpublish_budget_s,
            model_timeout_s=settings.acpublish_model_timeout_s,
            workflow=WorkflowInference(
                container.model_inference, container.object_store, reader
            ),
        ),
    )


def build_dataset_collector(container: Container) -> DatasetCollector:
    """装配台账聚合采集循环。Args: container。"""
    return DatasetCollector(
        context=CollectorContext(
            database=container.dataset_sessions(),
            history=container.history,
            dirty=container.dataset.dirty,
            settings=container.settings,
        ),
        lease=container.require_worker_leases().dataset,
    )


def build_dataset_retention(container: Container) -> DatasetRetention:
    """装配台账保留期清理循环。Args: container。"""
    return DatasetRetention(
        context=RetentionContext(
            database=container.dataset_sessions(),
            anchor=RetentionAnchor(store=container.cache),
            dirty=container.dataset.dirty,
            settings=container.settings,
        ),
        lease=container.require_worker_leases().dataset_retention,
    )


def build_daily_scheduler(container: Container) -> DailyScheduler:
    """装配日增量任务调度器。Args: container。"""
    settings = container.settings
    return DailyScheduler(
        database=container.database,
        stream=container.stream,
        lease=container.require_worker_leases().ac_daily,
        options=SchedulerOptions(
            target=_daily_target(container),
            interval_s=settings.acdaily_scheduler_interval_s,
            timezone=settings.acsource_timezone,
        ),
    )


def build_daily_consumer(container: Container) -> DailyConsumer:
    """装配日增量任务消费者。Args: container。"""
    settings = container.settings
    return DailyConsumer(
        database=container.database,
        stream=container.stream,
        context=build_extraction_context(container),
        shutdown_context=build_shutdown_extraction_context(container),
        options=DailyConsumerOptions(
            target=_daily_target(container),
            prefetch=settings.acdaily_prefetch,
            block_ms=settings.acdaily_block_ms,
            claim_idle_ms=settings.acdaily_claim_idle_ms,
            run_timeout_s=settings.acdaily_timeout_s,
            timezone=settings.acsource_timezone,
        ),
    )


def _daily_target(container: Container) -> StreamGroup:
    """构造日增量流消费组坐标。Args: container。"""
    settings = container.settings
    return StreamGroup(
        stream=settings.acdaily_stream,
        group=settings.acdaily_group,
        consumer=settings.app_instance,
    )


async def selfcheck(container: Container) -> None:
    """检查后台任务依赖可达性并记录日志。Args: container。"""
    settings = container.settings
    extra: dict[str, object] = {}
    if container.timeseries_client is not None:
        extra["timeseries"] = settings.timeseries_target()
        extra["is_timeseries_reachable"] = (
            await container.timeseries_client.ping()
        )
    if container.vector_milvus_client is not None:
        extra["vector"] = settings.vector_target()
        extra["is_vector_reachable"] = (
            await container.vector_milvus_client.ping()
        )
    _logger.info(
        "worker_selfcheck",
        "worker 依赖自检",
        postgres=settings.db_target(),
        redis=settings.redis_target(),
        is_postgres_reachable=await container.database.ping(),
        is_redis_reachable=await container.stream.ping(),
        **extra,
    )


async def run_until_stopped(
    runtime: WorkerRuntime, *, drain_timeout_s: float
) -> None:
    """运行全部消费循环并在终止后按序释放资源。

    Args: runtime, drain_timeout_s。
    """
    tasks = [
        asyncio.create_task(consumer.run(), name=type(consumer).__name__)
        for consumer in runtime.consumers
    ]
    try:
        await _wait_for_consumers(tasks, runtime.wait)
    finally:
        for consumer in runtime.consumers:
            consumer.stop()
        await asyncio.gather(
            *(consumer.drain(drain_timeout_s) for consumer in runtime.consumers)
        )
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for holder in runtime.leaseholders:
            await holder.release()
        await runtime.container.close()
    _logger.info("worker_stopped", "worker 已退出")


async def _wait_for_consumers(
    tasks: list[asyncio.Task[None]], wait: Wait
) -> None:
    """等待终止信号或任一消费循环异常退出。Args: tasks, wait。"""
    stopping = asyncio.ensure_future(wait())
    try:
        done, _ = await asyncio.wait(
            [stopping, *tasks], return_when=asyncio.FIRST_COMPLETED
        )
        if stopping in done:
            await stopping
            return
        for task in tasks:
            if task not in done:
                continue
            try:
                if not task.cancelled():
                    task.result()
                raise RuntimeError("consumer exited unexpectedly")
            except Exception as error:
                _logger.error(
                    "worker_consumer_exited",
                    "消费循环提前退出，停止 worker 等待重启",
                    consumer=task.get_name(),
                    error=error,
                )
                raise
    finally:
        stopping.cancel()
        await asyncio.gather(stopping, return_exceptions=True)


def _point_consumers(container: Container) -> tuple[Consumer, ...]:
    """按配置装配点位索引消费者。Args: container。"""
    if container.ai is None:
        return ()
    if container.vector_milvus_client is not None:
        return (
            PointIndexWorker(
                container.database,
                container.ai,
                pubsub=container.pubsub,
                vector_client=container.vector_milvus_client,
            ),
        )
    return (
        PointIndexWorker(
            container.database,
            container.ai,
            pubsub=container.pubsub,
            vector_database=container.resolved_vector_database,
        ),
    )


def _report_consumers(
    container: Container, pool: WordPool
) -> tuple[ReportWorker, ReportScheduler]:
    """装配报告生成与定时调度循环。Args: container, pool。"""
    settings = container.settings
    options = WorkerOptions(
        database=container.dataset_sessions(),
        stream=container.stream,
        store=container.object_store,
        consumer=settings.app_instance,
        collect_ports=CollectPorts(
            snapshots=container.snapshots,
            history=container.history,
            states=SourceStateSource(
                history=container.history, database=container.state_database
            ),
        ),
        settings=settings,
        cipher=container.credential_cipher,
    )
    return (
        ReportWorker(options, pool),
        ReportScheduler(
            options,
            settings.dataset_bucket_timezone,
            settings.report_schedule_enabled,
            lease=container.require_worker_leases().report_scheduler,
        ),
    )


async def _check_compressor(settings: Settings) -> CompressorRuntime:
    """校验并记录模型压缩运行时路径。Args: settings。"""
    runtime = await asyncio.to_thread(
        resolve_compressor,
        node=settings.assetcompress_node,
        script=settings.assetcompress_script,
    )
    _logger.info(
        "asset_compress_runtime_ready",
        "模型压缩程序路径校验通过",
        node=runtime.node,
        script=str(runtime.script),
    )
    return runtime


async def _prepare_worker(container: Container) -> Container:
    """执行自检并加载后台运行参数。Args: container。"""
    try:
        await selfcheck(container)
        return await tuned_worker(container)
    except BaseException:
        await container.close()
        raise


def _hvac_consumers(container: Container) -> tuple[Consumer, ...]:
    """装配空调预测与开机事件相关后台消费循环。Args: container。"""
    return (
        build_consumer(container),
        build_shutdown_consumer(container),
        build_trainer(container),
        build_ac_dispatcher(container),
        AcTrainingScheduler(container.database),
        build_daily_consumer(container),
        build_prediction_backfill_worker(container),
        build_shutdown_prediction_backfill_worker(container),
    )


async def serve(settings: Settings, *, wait: Wait) -> None:
    """装配后台任务角色并运行至收到终止信号。Args: settings, wait。"""
    compressor_runtime = await _check_compressor(settings)
    container = build_container(settings)
    register_provider(
        ModelingAnalysisProvider(
            store=container.object_store,
            inference=container.model_inference,
        )
    )
    container = await _prepare_worker(container)
    node_pool, rule_pool, word_pool = (
        NodePool(max_workers=2),
        NodePool(),
        WordPool(),
    )
    publisher = build_publish_loop(container)
    air = build_compressed_air(container)
    scheduler = build_daily_scheduler(container)
    collector = build_dataset_collector(container)
    retention = build_dataset_retention(container)
    modeling_retention = build_modeling_retention(container)
    report_worker, report_scheduler = _report_consumers(container, word_pool)
    try:
        await run_until_stopped(
            WorkerRuntime(
                consumers=(
                    *_hvac_consumers(container),
                    publisher,
                    *air,
                    scheduler,
                    build_model_compressor(container, compressor_runtime),
                    collector,
                    retention,
                    build_modeling_runner(container, pool=node_pool),
                    build_modeling_runner(
                        container, pool=rule_pool, is_rule_calculation=True
                    ),
                    modeling_retention,
                    build_modeling_scheduler(container),
                    report_worker,
                    report_scheduler,
                    *_point_consumers(container),
                ),
                leaseholders=(
                    publisher,
                    *air,
                    scheduler,
                    collector,
                    retention,
                    modeling_retention,
                    report_scheduler,
                ),
                container=container,
                wait=wait,
            ),
            drain_timeout_s=settings.app_drain_timeout_s,
        )
    finally:
        node_pool.shutdown()
        rule_pool.shutdown()
        word_pool.close()


def run(settings: Settings) -> None:  # pragma: no cover - 进程入口
    """后台任务角色进程入口。Args: settings。"""
    configure_logging(
        service=settings.app_name,
        role=settings.app_role,
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    asyncio.run(serve(settings, wait=wait_for_termination))
