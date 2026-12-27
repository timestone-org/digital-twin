"""提供知识库后台 worker 进程的装配、运行与优雅关停入口。"""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol

from knowledge_server.apps.knowledge.crud.session_route import (
    paired_session_factory,
)
from knowledge_server.apps.knowledge.services.assembly import index_pair
from knowledge_server.apps.knowledge.services.embedding import (
    NullEmbedder,
    SnapshotEmbedder,
)
from knowledge_server.apps.knowledge.services.embedding.catalog import (
    close_embedding,
)
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestDeps,
)
from knowledge_server.apps.knowledge.services.ingest_queue import (
    source_version_group,
)
from knowledge_server.apps.knowledge.services.ingest_worker import (
    ConsumerOptions,
    IngestConsumer,
    IngestStreams,
)
from knowledge_server.apps.knowledge.services.parse_pool import RecyclingPool
from knowledge_server.apps.knowledge.services.reembedding_worker import (
    ReembeddingConsumer,
    ReembeddingSteps,
    reembedding_timeouts,
)
from knowledge_server.apps.knowledge.services.reranking import close_reranker
from knowledge_server.apps.knowledge.services.source_recovery import (
    SourceVersionRecovery,
)
from knowledge_server.container import Container, build_container
from knowledge_server.schema import (
    read_milvus_schema_facts,
    read_schema_facts,
)
from knowledge_server.settings import Settings
from lib.lifespan import wait_for_termination
from lib.logging import configure_logging, get_logger
from lib.stream import StreamGroup

_logger = get_logger("knowledge.worker")

Wait = Callable[[], Awaitable[None]]

DRAIN_TIMEOUT_S = 30.0  # 停止信号后等待当前任务收尾的超时（秒）


class Consumer(Protocol):
    """定义后台消费循环的运行、停收与排空契约。"""

    async def run(self) -> None:
        """启动消费循环。"""
        ...

    def stop(self) -> None:
        """停止接收新任务。"""
        ...

    async def drain(self, timeout_s: float) -> None:
        """等待当前处理中任务完成。

        Args: timeout_s。
        """
        ...


@dataclass(frozen=True)
class WorkerRuntime:
    """封装单次 worker 运行所需的消费循环、容器与停止信号。"""

    consumers: tuple[Consumer, ...]
    container: Container
    wait: Wait
    pool: RecyclingPool | None = None  # 文档解析工作池；仅 worker 角色创建


def build_runtime(container: Container, wait: Wait) -> WorkerRuntime:
    """基于容器与停止等待函数装配 worker 运行时。

    Args: container, wait。
    """
    pool = RecyclingPool()
    regular = container.ingest_group()
    version_group = source_version_group(regular)
    return WorkerRuntime(
        consumers=(
            IngestStreams(
                _ingest_consumer(container, pool, regular),
                _ingest_consumer(container, pool, version_group),
                container.settings.ingest_block_ms,
            ),
            _reembedding_consumer(container, regular, version_group),
        ),
        container=container,
        wait=wait,
        pool=pool,
    )


def _refresh_for_reembedding(
    container: Container,
) -> Callable[[], Awaitable[object]]:
    """创建用于重嵌入批次前确认目录状态的回调。

    Args: container。
    """

    async def refresh() -> object:
        """确认当前模型目录快照为最新状态。"""
        return await container.catalog.confirm_current()

    return refresh


def _reembedding_consumer(
    container: Container, regular: StreamGroup, target: StreamGroup
) -> ReembeddingConsumer:
    """装配文档重嵌入与来源恢复消费者。

    Args: container, regular, target。
    """
    sessions = paired_session_factory(
        container.database,
        container.vector_database,
        milvus_client=container.vector_milvus_client,
    )
    recovery = SourceVersionRecovery(
        sessions,
        container.stream,
        target,
        container.settings.ingest_claim_idle_ms / 1000,
        regular_target=regular,
        is_generation_enabled=(
            container.settings.ingest_generation_write_enabled
        ),
    )
    batch_timeout_s, lease_seconds = reembedding_timeouts(
        container.settings.embedding_timeout_s
    )
    steps = ReembeddingSteps(
        sessions,
        (
            container.embedder
            if isinstance(container.embedder, SnapshotEmbedder)
            else NullEmbedder()
        ),
        _refresh_for_reembedding(container),
        container.settings.embedding_batch_size,
        batch_timeout_s=batch_timeout_s,
        lease_seconds=lease_seconds,
    )
    return ReembeddingConsumer(steps, recover_sources=recovery.run_one)


def _ingest_consumer(
    container: Container, pool: RecyclingPool, target: StreamGroup
) -> IngestConsumer:
    """装配文档摄取消费者。

    Args: container, pool, target。
    """
    settings = container.settings
    return IngestConsumer(
        stream=container.stream,
        database=container.database,
        vector_database=container.vector_database,
        milvus_client=container.vector_milvus_client,
        deps=IngestDeps(
            sources=container.sources,
            embedder=container.embedder,
            indexes=index_pair(settings, container.schema),
            pool=pool,
            store=container.objectstore,
            parse_timeout_s=settings.parse_timeout_s,
            batch_size=settings.embedding_batch_size,
            chunk_min_tokens=settings.chunk_min_tokens,
            chunk_overlap_chars=settings.chunk_overlap_chars,
            refresh=container.catalog.refresh,
            external_parsers=container.external_parsers,
            external_parse_timeout_s=settings.external_parse_timeout_s,
            previewer=container.previewer,
        ),
        options=ConsumerOptions(
            target=target,
            block_ms=settings.ingest_block_ms,
            batch=settings.ingest_batch,
            timeout_s=settings.ingest_timeout_s,
            claim_idle_ms=settings.ingest_claim_idle_ms,
        ),
    )


async def run_until_stopped(runtime: WorkerRuntime) -> None:
    """启动全部消费循环并在收到停止信号后优雅关停。

    Args: runtime。
    """
    tasks = [
        asyncio.create_task(one.run(), name=type(one).__name__)
        for one in runtime.consumers
    ]
    _logger.info("worker_started", "摄取循环已就绪", loops=len(tasks))
    try:
        await runtime.wait()
    finally:
        await _shutdown(runtime, tasks)


async def _safe_close(
    name: str, action: Callable[[], Awaitable[object]]
) -> None:
    """隔离单个资源的关闭异常，避免阻塞后续连接池释放。

    Args: name, action。
    """
    try:
        await action()
    except Exception as error:
        _logger.warning(
            "worker_resource_close_failed",
            "关闭 worker 资源失败，继续释放其余资源",
            resource=name,
            error_type=type(error).__name__,
        )


class _AsyncClosable(Protocol):
    """描述支持异步关闭方法的客户端协议。"""

    async def aclose(self) -> None:
        """异步释放客户端连接资源。"""
        ...


async def _close_optional_client(client: _AsyncClosable | None) -> None:
    """在客户端已装配时执行异步关闭。Args: client。"""
    if client is not None:
        await client.aclose()


async def _shutdown(
    runtime: WorkerRuntime, tasks: list[asyncio.Task[None]]
) -> None:
    """停止接收新任务、等待排空并逐项隔离释放运行时资源。

    Args: runtime, tasks。
    """
    for one in runtime.consumers:
        one.stop()
    await asyncio.gather(
        *(one.drain(DRAIN_TIMEOUT_S) for one in runtime.consumers)
    )
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    if runtime.pool is not None:
        runtime.pool.close()
    await _safe_close(
        "embedder", lambda: close_embedding(runtime.container.embedder)
    )
    await _safe_close(
        "reranker", lambda: close_reranker(runtime.container.reranker)
    )
    await _safe_close(
        "platform",
        lambda: _close_optional_client(runtime.container.platform),
    )
    await _safe_close(
        "catalog",
        lambda: _close_optional_client(runtime.container.catalog),
    )
    await _safe_close(
        "tokens",
        lambda: _close_optional_client(runtime.container.tokens),
    )
    await _safe_close("stream", runtime.container.stream.close)
    await _safe_close("cache", runtime.container.cache.close)
    if runtime.container.vector_milvus_client is not None:
        await _safe_close(
            "vector_milvus_client",
            runtime.container.vector_milvus_client.dispose,
        )
    elif runtime.container.vector_db is not runtime.container.database:
        await _safe_close("vector_db", runtime.container.vector_db.dispose)
    await _safe_close("database", runtime.container.database.dispose)
    _logger.info("worker_stopped", "摄取循环已收摊")


async def run_worker(settings: Settings) -> None:
    """初始化日志与依赖并启动 worker 主循环。

    Args: settings。
    """
    configure_logging(
        service=settings.app_name,
        role=settings.app_role,
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    container = build_container(settings)
    if container.previewer is not None:
        await container.previewer.probe()
    if container.vector_milvus_client is not None:
        await read_milvus_schema_facts(
            container.vector_milvus_client,
            container.schema,
            container.settings.embedding_dimensions,
        )
    else:
        await read_schema_facts(
            container.vector_db,
            container.schema,
            container.settings.embedding_dimensions,
        )
    await run_until_stopped(build_runtime(container, wait_for_termination))
