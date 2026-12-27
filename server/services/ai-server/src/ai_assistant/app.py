"""装配 AI 助手服务的 FastAPI 应用实例与运行生命周期。"""

from fastapi import FastAPI

from ai_assistant.apps.chat.api import ROUTERS as CHAT_ROUTERS
from ai_assistant.apps.workflow.api import router as workflow_router
from ai_assistant.apps.workflow.services import load_instructions
from ai_assistant.container import Container, build_container
from ai_assistant.settings import API_PREFIX, Settings
from ai_server.apps.runtime_params.api import assistant_router
from lib.lifespan import LifespanHook
from lib.logging import configure_logging
from lib.web import ApiSurface, ReadinessProbe, Runtime, create_app
from llmcore import DynamicEmbeddingAdapter


def build_app(settings: Settings) -> FastAPI:
    """按配置构建并装配 AI 助手应用实例。Args: settings。"""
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
    app.state.workflow_instructions = load_instructions()
    return app


def api_surface(
    container: Container, *, should_close_cache: bool = True
) -> ApiSurface:
    """装配助手路由、就绪探针与启停钩子。

    Args: container, should_close_cache。
    """
    return ApiSurface(
        title="DigitalTwin AI Assistant",
        prefix=API_PREFIX,
        routers=(assistant_router, *CHAT_ROUTERS, workflow_router),
        readiness_probes=_probes(container),
        lifespan_hooks=_hooks(container, should_close_cache=should_close_cache),
    )


def _hooks(
    container: Container, *, should_close_cache: bool = True
) -> tuple[LifespanHook, ...]:
    """构建 AI 助手服务的启停钩子及关停顺序。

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
    return (
        _catalog_hook(container),
        LifespanHook(
            name="attachments",
            shutdown=container.attachments.close,
            shutdown_order=40,
        ),
        LifespanHook(
            name="mcp",
            shutdown=container.mcp.client.close,
            shutdown_order=45,
        ),
        _knowledge_hook(container),
        _embedder_hook(container),
        LifespanHook(
            name="platform",
            shutdown=container.platform.close,
            shutdown_order=50,
        ),
        LifespanHook(
            name="auth",
            shutdown=container.auth.close,
            shutdown_order=55,
        ),
        LifespanHook(
            name="llm-tokens",
            shutdown=container.logins.tokens.aclose,
            shutdown_order=86,
        ),
        *cache_hooks,
        LifespanHook(
            name="database",
            shutdown=container.database.dispose,
            shutdown_order=99,
        ),
        *(
            ()
            if container.vector_client is None
            else (
                LifespanHook(
                    name="vector_client",
                    shutdown=container.vector_client.dispose,
                    shutdown_order=99,
                ),
            )
        ),
    )


def _catalog_hook(container: Container) -> LifespanHook:
    """构建启动时预热并在关停时释放模型目录的生命周期钩子。Args: container。"""

    async def prefetch() -> None:
        """刷新模型目录缓存。"""
        await container.catalog.refresh()

    return LifespanHook(
        name="llm-catalog",
        startup=prefetch,
        shutdown=container.catalog.aclose,
        startup_order=20,
        shutdown_order=86,
    )


def _knowledge_hook(container: Container) -> LifespanHook:
    """构建知识库客户端的关停钩子。Args: container。"""
    client = container.knowledge
    return LifespanHook(
        name="knowledge",
        shutdown=None if client is None else client.close,
        shutdown_order=48,
    )


def _embedder_hook(container: Container) -> LifespanHook:
    """构建嵌入适配器的关停钩子。Args: container。"""
    embedder = container.embedder
    shutdown = (
        embedder.aclose
        if isinstance(embedder, DynamicEmbeddingAdapter)
        else None
    )
    return LifespanHook(
        name="embedder",
        shutdown=shutdown,
        shutdown_order=49,
    )


def _probes(container: Container) -> tuple[ReadinessProbe, ...]:
    """构建 AI 助手服务的就绪探针集合。Args: container。"""
    extra: tuple[ReadinessProbe, ...] = (
        ()
        if container.vector_client is None
        else (
            ReadinessProbe(name="vector", check=container.vector_client.ping),
        )
    )
    return (
        ReadinessProbe(name="postgres", check=container.database.ping),
        *extra,
        ReadinessProbe(name="redis", check=container.cache.ping),
    )
