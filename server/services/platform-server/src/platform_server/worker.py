"""worker 角色的进程装配与关停；顺序见 docs/agents/runtime-resilience.md §8。"""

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
from platform_server.apps.hvac.deps import build_ac_dispatcher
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
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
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

# 一天的秒数，清理周期用
_DAY_S = 86400.0

Wait = Callable[[], Awaitable[None]]


class Consumer(Protocol):
    """一条消费循环的最小面：跑、停收新活、等手上那条跑完。"""

    async def run(self) -> None: ...

    def stop(self) -> None: ...

    async def drain(self, timeout_s: float) -> None: ...


class LeaseHolder(Protocol):
    """持着单活租约的那些循环：关停时要主动让位。"""

    async def release(self) -> None: ...


@dataclass(frozen=True)
class WorkerRuntime:
    """一次 worker 运行：跑什么、等什么信号、到点关谁。"""

    consumers: tuple[Consumer, ...]
    # ⚠ 与 `consumers` 有重叠：持租约的循环同时也是消费循环。分开列是因为
    # 关停时它们多一步「让租约」，而那一步的位置是硬约束（见 run_until_stopped）
    leaseholders: tuple[LeaseHolder, ...]
    container: Container
    wait: Wait


def build_consumer(container: Container) -> ShardConsumer:
    """按配置装出分片消费者。Args: container。"""
    settings = container.settings
    return ShardConsumer(
        database=container.database,
        stream=container.stream,
        context=_extraction_context(container),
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
    """按配置装出模型压缩消费者。

    ⚠ 压缩真正跑在 Node 子进程里（Python 没有可用的 glTF Draco 编码器，
    ADR-0022），故这条循环本身不吃 CPU，与其它消费循环共用事件循环无碍。
    Args: container, runtime。
    """
    settings = container.settings
    options = CompressOptions(
        target=StreamGroup(
            stream=settings.assetcompress_stream,
            group=settings.assetcompress_group,
            consumer=settings.app_instance,
        ),
        script=runtime.script,
        node=runtime.node,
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
    """装配训练消费者及其进程池。Args: container, pool。"""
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
    """装出训练或规则消费者。Args: container, pool, is_rule_calculation。"""
    settings = container.settings
    target = modeling_target(settings)
    if is_rule_calculation:
        target = rules_target(target)
    return RunConsumer(
        sessions=container.database,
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
                source=container.ac_source, timezone=settings.acsource_timezone
            ),
        ),
    )


def build_modeling_retention(container: Container) -> ModelingRetention:
    """装出建模保留期清理循环；Args: container。"""
    settings = container.settings
    return ModelingRetention(
        sessions=container.database,
        store=container.object_store,
        lease=container.modeling_retention_lease,
        options=RetentionOptions(
            keep_per_pipeline=settings.modeling_run_keep_per_pipeline,
            retention_days=settings.modeling_run_retention_days,
            stale_minutes=settings.modeling_stale_minutes,
            interval_s=_DAY_S,
        ),
    )


def build_modeling_scheduler(container: Container) -> ModelingScheduler:
    """装出建模调度及产物清理 worker。Args: container。"""
    return ModelingScheduler.from_settings(
        container.database,
        container.stream,
        container.settings,
        container.object_store,
    )


def build_publish_loop(container: Container) -> PublishLoop:
    """按配置装出预测下发循环。Args: container。"""
    settings = container.settings
    reader = AcSourceReader(
        source=container.ac_source, timezone=settings.acsource_timezone
    )
    return PublishLoop(
        database=container.database,
        lease=container.ac_publish_lease,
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
    """按配置装出台账聚合采集循环。

    ⚠ 它没有「节奏」形参：总开关、节拍与三个上限全部在**每一拍**里从运行参数
    表现读，界面上一改下一拍就生效（docs/DATASET_DESIGN.md §13）。启动时抄一份
    的话，运维关掉开关之后还要重启一次进程才停得下来。
    Args: container。
    """
    return DatasetCollector(
        context=CollectorContext(
            database=container.database,
            # ⚠ 走归档库自己的只读池：一次跨月的时序扫描不该把台账的写连接
            # 连同它持有的锁一起占住（ADR-0003 写独占读放行）
            history=container.history,
            dirty=container.dataset.dirty,
            settings=container.settings,
        ),
        lease=container.dataset.lease,
    )


def build_dataset_retention(container: Container) -> DatasetRetention:
    """按配置装出台账保留期清理循环。

    ⚠ 它与聚合采集器**各持一把租约**：共用一把会让「今晚采不采」顺带决定
    「今晚清不清」，而两条循环的节奏差着三个量级（一分钟 vs 一天）。
    ⚠ 同样没有「节奏」形参：总开关、周期与两个上限全部在**每一趟**里从运行
    参数表现读（docs/DATASET_DESIGN.md §15）。
    Args: container。
    """
    return DatasetRetention(
        context=RetentionContext(
            database=container.database,
            # 执行锚点落在 Redis 上：它要挡的正是「进程重启把节奏清零」
            anchor=RetentionAnchor(store=container.cache),
            dirty=container.dataset.dirty,
            settings=container.settings,
        ),
        lease=container.dataset.retention_lease,
    )


def build_daily_scheduler(container: Container) -> DailyScheduler:
    """按配置装出日增量的调度器（只入队，抽取在消费者端）。Args: container。"""
    settings = container.settings
    return DailyScheduler(
        database=container.database,
        stream=container.stream,
        lease=container.ac_daily_lease,
        options=SchedulerOptions(
            target=_daily_target(container),
            interval_s=settings.acdaily_scheduler_interval_s,
            timezone=settings.acsource_timezone,
        ),
    )


def build_daily_consumer(container: Container) -> DailyConsumer:
    """按配置装出日增量的消费者。Args: container。"""
    settings = container.settings
    return DailyConsumer(
        database=container.database,
        stream=container.stream,
        context=_extraction_context(container),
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
    """日增量流的消费组坐标。Args: container。"""
    settings = container.settings
    return StreamGroup(
        stream=settings.acdaily_stream,
        group=settings.acdaily_group,
        consumer=settings.app_instance,
    )


def _extraction_context(container: Container) -> ExtractionContext:
    """抽取要用的协作对象与参数，分片与日增量共用。Args: container。"""
    settings = container.settings
    return ExtractionContext(
        reader=AcSourceReader(
            source=container.ac_source, timezone=settings.acsource_timezone
        ),
        rules=ExtractionRules(),
        max_rows=settings.acstartup_max_rows,
    )


async def selfcheck(container: Container) -> None:
    """启动自检：把依赖可达性写进日志，不可达不阻断启动。

    ⚠ worker 不挂就绪探针：它不接流量，「摘掉它」没有意义，能不能干活由队列的
    待确认表说话。
    Args: container。
    """
    settings = container.settings
    _logger.info(
        "worker_selfcheck",
        "worker 依赖自检",
        postgres=settings.postgres_target(),
        redis=settings.redis_target(),
        is_postgres_reachable=await container.database.ping(),
        is_redis_reachable=await container.stream.ping(),
    )


async def run_until_stopped(
    runtime: WorkerRuntime, *, drain_timeout_s: float
) -> None:
    """跑起全部消费循环，收到信号后按顺序收摊。

    ⚠ 顺序不能换：先停收新活，再等手上那条跑完，然后让租约，最后才关连接池。
    反过来会让在途任务拿着一个已经关掉的连接池，跑到一半失败而消息已经确认；
    而让租约排在关资源**之前**，是因为让位要连得上 Redis——排在后面就只能等它
    自然过期，接任的副本白等一整个 TTL。让租约排在 drain **之后**，是因为
    让位时手上那一拍必须已经写完，否则接任者会与我们同时往一个点位写。
    Args: runtime, drain_timeout_s。
    """
    tasks = [
        asyncio.create_task(consumer.run(), name=type(consumer).__name__)
        for consumer in runtime.consumers
    ]
    try:
        await _wait_for_consumers(tasks, runtime.wait)
    finally:
        # 1 停收新活 → 2 drain 并行等各自手上那条跑完（墙钟取最慢的一条）
        for consumer in runtime.consumers:
            consumer.stop()
        await asyncio.gather(
            *(consumer.drain(drain_timeout_s) for consumer in runtime.consumers)
        )
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # 3 让租约（要连得上 Redis，故排在关资源之前）
        for holder in runtime.leaseholders:
            await holder.release()
        # 4 让资源：队列 → 外库 → 连接池，连接池最后关
        await _release(runtime.container)
    _logger.info("worker_stopped", "worker 已退出")


async def _wait_for_consumers(
    tasks: list[asyncio.Task[None]], wait: Wait
) -> None:
    """消费循环提前退出即终止进程，由部署层重启。Args: tasks, wait。"""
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


async def _release(container: Container) -> None:
    """释放进程资源，连接池在租约释放后关闭。Args: container。"""
    await container.stream.close()
    await container.cache.close()
    await container.nodes.close()
    if container.ai is not None:
        await container.ai.close()
    await container.model_inference.close()
    await container.ac_publish_lease.close()
    await container.ac_daily_lease.close()
    await container.dataset.lease.close()
    await container.dataset.retention_lease.close()
    await container.modeling_retention_lease.close()
    if container.report_scheduler_lease is not None:
        await container.report_scheduler_lease.close()
    await container.snapshots.close()
    await container.ac_source.dispose()
    await container.history_database.dispose()
    await container.database.dispose()


def _point_consumers(container: Container) -> tuple[Consumer, ...]:
    """只有配置了 AI 服务的部署装配索引消费者。Args: container。"""
    if container.ai is None:
        return ()
    return (
        PointIndexWorker(
            container.database, container.ai, pubsub=container.pubsub
        ),
    )


def _report_consumers(
    container: Container, pool: WordPool
) -> tuple[ReportWorker, ReportScheduler]:
    """装配报告生成与单活定时调度。Args: container, pool。"""
    settings = container.settings
    options = WorkerOptions(
        database=container.database,
        stream=container.stream,
        store=container.object_store,
        consumer=settings.app_instance,
        connections=settings.report_connections,
        collect_ports=CollectPorts(
            snapshots=container.snapshots,
            history=container.history,
            states=SourceStateSource(history=container.history),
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
            lease=container.report_scheduler_lease,
        ),
    )


async def _check_compressor(settings: Settings) -> CompressorRuntime:
    """校验并记录模型压缩路径。Args: settings。"""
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
    """自检并读取后台运行参数，失败时释放已建连接池。Args: container。"""
    try:
        await selfcheck(container)
        return await tuned_worker(container)
    except BaseException:
        await _release(container)
        raise


async def serve(settings: Settings, *, wait: Wait) -> None:
    """装配并跑到收到终止信号为止。Args: settings, wait。"""
    compressor_runtime = await _check_compressor(settings)
    container = build_container(settings)
    # ⚠ worker 也要注册：回填与重算跑在这里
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
    scheduler = build_daily_scheduler(container)
    collector = build_dataset_collector(container)
    retention = build_dataset_retention(container)
    modeling_retention = build_modeling_retention(container)
    report_worker, report_scheduler = _report_consumers(container, word_pool)
    try:
        await run_until_stopped(
            WorkerRuntime(
                consumers=(
                    build_consumer(container),
                    build_trainer(container),
                    build_ac_dispatcher(container),
                    AcTrainingScheduler(container.database),
                    publisher,
                    scheduler,
                    build_daily_consumer(container),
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
    """worker 角色的入口。Args: settings。"""
    configure_logging(
        service=settings.app_name,
        role=settings.app_role,
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    asyncio.run(serve(settings, wait=wait_for_termination))
