"""装配知识库服务的 FastAPI 应用实例与运行生命周期。"""

from collections.abc import Awaitable, Callable
from functools import partial

from fastapi import FastAPI

from ai_server.apps.runtime_params.api import knowledge_router
from knowledge_server.apps.chat.api import CHAT_ROUTERS
from knowledge_server.apps.knowledge.api import ROUTERS
from knowledge_server.apps.knowledge.services.embedding.catalog import (
    close_embedding,
)
from knowledge_server.apps.knowledge.services.reranking import close_reranker
from knowledge_server.apps.speech.api import SPEECH_ROUTERS
from knowledge_server.container import Container, build_container
from knowledge_server.schema import (
    read_milvus_schema_facts,
    read_schema_facts,
)
from knowledge_server.settings import API_PREFIX, Settings
from lib.lifespan import LifespanHook
from lib.logging import configure_logging
from lib.web import ApiSurface, ReadinessProbe, Runtime, create_app


def build_app(settings: Settings) -> FastAPI:
    """按配置构建并装配知识库应用实例。Args: settings。"""
    configure_logging(
        service=settings.app_name,
        role=settings.app_role,
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    container = build_container(settings)
    surface = api_surface(container)
    app = create_app(
        title=surface.title,
        prefix=surface.prefix,
        routers=surface.routers,
        runtime=Runtime(
            lifespan_hooks=surface.lifespan_hooks,
            readiness_probes=surface.readiness_probes,
            drain_timeout_s=settings.app_drain_timeout_s,
        ),
    )
    app.state.container = container
    return app


def api_surface(
    container: Container, *, should_close_cache: bool = True
) -> ApiSurface:
    """装配知识库路由、就绪探针与启停钩子。

    Args: container, should_close_cache。
    """
    return ApiSurface(
        title="DigitalTwin Knowledge",
        prefix=API_PREFIX,
        routers=(knowledge_router, *ROUTERS, *CHAT_ROUTERS, *SPEECH_ROUTERS),
        readiness_probes=_probes(container),
        lifespan_hooks=_hooks(container, should_close_cache=should_close_cache),
    )


def _hooks(
    container: Container, *, should_close_cache: bool = True
) -> tuple[LifespanHook, ...]:
    """构建知识库服务的启停钩子及关停顺序。

    Args: container, should_close_cache。
    """
    cache_hooks = (
        (
            LifespanHook(
                name="cache",
                shutdown=container.cache.close,
                shutdown_order=90,
            ),
        )
        if should_close_cache
        else ()
    )
    token_hooks = (
        ()
        if container.tokens is None
        else (
            LifespanHook(
                name="llm-tokens",
                shutdown=container.tokens.aclose,
                shutdown_order=86,
            ),
        )
    )
    return (
        LifespanHook(
            name="embedding-http",
            shutdown=partial(close_embedding, container.embedder),
            shutdown_order=69,
        ),
        LifespanHook(
            name="reranker-http",
            shutdown=partial(close_reranker, container.reranker),
            shutdown_order=70,
        ),
        LifespanHook(
            name="schema-facts",
            startup=_read_schema_facts(container),
            startup_order=20,
        ),
        LifespanHook(
            name="llm-catalog",
            startup=_prefetch_catalog(container),
            shutdown=container.catalog.aclose,
            startup_order=25,
            shutdown_order=86,
        ),
        LifespanHook(
            name="platform",
            shutdown=container.platform.aclose,
            shutdown_order=50,
        ),
        LifespanHook(
            name="stream",
            shutdown=container.stream.close,
            shutdown_order=85,
        ),
        *token_hooks,
        *cache_hooks,
        LifespanHook(
            name="database",
            shutdown=container.database.dispose,
            shutdown_order=99,
        ),
        *_vector_shutdown_hooks(container),
    )


def _vector_shutdown_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """按向量存储类型构建对应的关停释放钩子。Args: container。"""
    if container.vector_milvus_client is not None:
        return (
            LifespanHook(
                name="vector_milvus_client",
                shutdown=container.vector_milvus_client.dispose,
                shutdown_order=99,
            ),
        )
    if container.vector_db is container.database:
        return ()
    return (
        LifespanHook(
            name="vector_database",
            shutdown=container.vector_db.dispose,
            shutdown_order=99,
        ),
    )


def _read_schema_facts(container: Container) -> Callable[[], Awaitable[None]]:
    """构建启动时读取向量库结构信息的生命周期钩子。Args: container。"""

    async def read() -> None:
        """读取数据库向量列或 Milvus 集合结构信息。"""
        if container.vector_milvus_client is not None:
            await read_milvus_schema_facts(
                container.vector_milvus_client,
                container.schema,
                container.settings.embedding_dimensions,
            )
            return
        await read_schema_facts(
            container.vector_db,
            container.schema,
            container.settings.embedding_dimensions,
        )

    return read


def _prefetch_catalog(container: Container) -> Callable[[], Awaitable[None]]:
    """构建启动时预热模型目录的生命周期钩子。Args: container。"""

    async def prefetch() -> None:
        """刷新模型目录缓存。"""
        await container.catalog.refresh()

    return prefetch


def _probes(container: Container) -> tuple[ReadinessProbe, ...]:
    """构建知识库服务的就绪探针集合。Args: container。"""
    if container.vector_milvus_client is not None:
        extra: tuple[ReadinessProbe, ...] = (
            ReadinessProbe(
                name="vector", check=container.vector_milvus_client.ping
            ),
        )
    elif container.vector_db is not container.database:
        extra = (ReadinessProbe(name="vector", check=container.vector_db.ping),)
    else:
        extra = ()
    return (
        ReadinessProbe(name="postgres", check=container.database.ping),
        *extra,
        ReadinessProbe(name="redis", check=container.cache.ping),
    )
