"""装配本服务的 FastAPI 实例。

中间件、异常映射、探针由 `lib.web.create_app` 统一给。
"""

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
    """按配置造出应用。测试可传入自造的 Settings。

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


def api_surface(container: Container) -> ApiSurface:
    """装配助手路由、就绪探针与启停钩子。Args: container。"""
    return ApiSurface(
        title="DigitalTwin AI Assistant",
        prefix=API_PREFIX,
        routers=(assistant_router, *CHAT_ROUTERS, workflow_router),
        readiness_probes=_probes(container),
        lifespan_hooks=_hooks(container),
    )


def _hooks(container: Container) -> tuple[LifespanHook, ...]:
    """启停钩子。

    ⚠ 关停顺序不是启动的逆序：外部存储最后关，在途的回合还要用它们把
    「这一步失败了」写回步骤表——写不进去的话，界面上那一步会永远转圈。

    Args: container。
    """
    return (
        _catalog_hook(container),
        LifespanHook(
            name="attachments",
            shutdown=container.attachments.close,
            shutdown_order=40,
        ),
        LifespanHook(
            name="mcp",
            # ⚠ 与 platform 同一档：在途的回合还可能正等某一路 MCP 答复
            shutdown=container.mcp.client.close,
            shutdown_order=45,
        ),
        # ⚠ 与 platform 同档：在途的回合还可能正等一次检索答复
        _knowledge_hook(container),
        _embedder_hook(container),
        LifespanHook(
            name="platform",
            # ⚠ 停在存储之前：在途的回合还可能正等它答复，而那之后才轮到
            # 把「这一步失败了」写回步骤表
            shutdown=container.platform.close,
            shutdown_order=50,
        ),
        LifespanHook(
            name="auth",
            # ⚠ 排在 platform 之后：在途的调用可能正卡在续签那一跳上，
            # 先收它的池子等于把那次调用变成一条连接被拔掉的错
            shutdown=container.auth.close,
            shutdown_order=55,
        ),
        LifespanHook(
            name="cache",
            shutdown=container.cache.close,
            shutdown_order=90,
        ),
        LifespanHook(
            name="database",
            shutdown=container.database.dispose,
            shutdown_order=99,
        ),
    )


def _catalog_hook(container: Container) -> LifespanHook:
    """启动时把目录拉一次再接流量。拉不到也不阻塞启动。

    ⚠ 不拉的话第一批回合读到的是空目录，全部退回环境变量那一档——而那一档
    可能根本没配。拉不到不抛：目录缓存自己吞掉失败、沿用空的那一份，随后
    每次调用按 TTL 再试。

    Args: container。
    """

    async def prefetch() -> None:
        await container.catalog.refresh()

    return LifespanHook(name="llm-catalog", startup=prefetch, startup_order=20)


def _knowledge_hook(container: Container) -> LifespanHook:
    """知识库读侧的关停钩子。没接时 `shutdown` 是 `None`。

    Args: container。
    """
    client = container.knowledge
    return LifespanHook(
        name="knowledge",
        shutdown=None if client is None else client.close,
        shutdown_order=48,
    )


def _embedder_hook(container: Container) -> LifespanHook:
    """长期记忆嵌入适配器的关停钩子。仅关闭支持 `aclose` 的动态适配器。

    Args: container。
    """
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
    """就绪探针。

    ⚠ 模型端点**不进探针**：它是外部依赖，抖一下就让整组副本被摘掉，
    而助手在模型不可达时仍要能列历史会话。模型可不可用由
    `/capabilities` 如实回答，不由就绪状态代表。

    Args: container。
    """
    return (
        ReadinessProbe(name="postgres", check=container.database.ping),
        ReadinessProbe(name="redis", check=container.cache.ping),
    )
