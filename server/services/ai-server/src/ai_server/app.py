"""装配 AI 服务的 HTTP 应用与两套兼容契约。"""

from fastapi import FastAPI

from ai_assistant.app import api_surface as assistant_surface
from ai_assistant.apps.workflow.services import load_instructions
from ai_assistant.container import Container as Assistant
from ai_assistant.container import build_container as build_assistant
from ai_assistant.settings import Settings as AssistantSettings
from ai_server.apps.llm_providers.api import ROUTERS as CATALOG_ROUTERS
from ai_server.apps.point_embeddings.api import router as point_router
from ai_server.catalog_container import build_catalog_container
from ai_server.model_runtime import (
    InProcessAsgiTransport,
    ModelClientsFactory,
)
from ai_server.settings import API_PREFIX, Settings
from knowledge_server.app import api_surface as knowledge_surface
from knowledge_server.container import Container as Knowledge
from knowledge_server.container import build_container as build_knowledge
from knowledge_server.settings import Settings as KnowledgeSettings
from lib.cache import Cache
from lib.lifespan import LifespanHook
from lib.logging import configure_logging
from lib.web import ApiSurface, ReadinessProbe, Runtime, create_app


class _CachePool:
    """按连接地址与超时复用缓存连接池并生成单次关停钩子。"""

    def __init__(self) -> None:
        """初始化缓存连接池表。"""
        self._caches: dict[tuple[str, float], Cache] = {}

    def get(self, *, url: str, timeout_s: float) -> Cache:
        """按连接配置获取或创建缓存客户端。Args: url, timeout_s。"""
        key = (url, timeout_s)
        found = self._caches.get(key)
        if found is None:
            found = Cache(url=url, timeout_s=timeout_s)
            self._caches[key] = found
        return found

    def hooks(self) -> tuple[LifespanHook, ...]:
        """为每个独立缓存连接池构造一条关停钩子。"""
        items = list(self._caches.values())
        if len(items) == 1:
            return (
                LifespanHook(
                    name="cache",
                    shutdown=items[0].close,
                    shutdown_order=97,
                ),
            )
        return tuple(
            LifespanHook(
                name=f"cache:{index}",
                shutdown=cache.close,
                shutdown_order=97,
            )
            for index, cache in enumerate(items, start=1)
        )


def build_app(
    settings: Settings,
    *,
    assistant: AssistantSettings | None,
    knowledge: KnowledgeSettings | None,
) -> FastAPI:
    """装配 HTTP 应用。Args: settings, assistant, knowledge。"""
    _configure(settings)
    caches = _CachePool()
    model_clients = ModelClientsFactory()
    assistant_container = _assistant(
        assistant, knowledge, model_clients, caches
    )
    knowledge_container = (
        build_knowledge(
            knowledge.model_copy(update={"app_role": "api"}),
            model_clients=model_clients,
            identity=(
                assistant_container.identity
                if assistant_container is not None
                else None
            ),
            cache=caches.get(
                url=knowledge.url(), timeout_s=knowledge.redis_timeout_s
            ),
        )
        if knowledge is not None
        else None
    )
    owner = assistant_container or knowledge_container
    catalog = build_catalog_container(
        settings, owner, cache=_catalog_cache(settings, owner, caches)
    )
    surfaces: list[ApiSurface] = []
    if assistant_container is not None:
        surfaces.append(
            assistant_surface(assistant_container, should_close_cache=False)
        )
    if knowledge_container is not None:
        surfaces.append(
            knowledge_surface(knowledge_container, should_close_cache=False)
        )
    app = create_app(
        title="DigitalTwin AI",
        prefix=API_PREFIX,
        surfaces=surfaces,
        routers=(*CATALOG_ROUTERS, point_router),
        runtime=Runtime(
            lifespan_hooks=(*catalog.hooks(), *caches.hooks()),
            readiness_probes=_service_probes(surfaces),
            drain_timeout_s=settings.app_drain_timeout_s,
        ),
    )
    _bind_modules(app, assistant_container, knowledge_container)
    app.state.catalog_container = catalog
    model_clients.bind_catalog(app)
    if (
        assistant_container is not None
        and knowledge_container is not None
        and assistant_container.knowledge is not None
    ):
        assistant_container.knowledge.use_transport(InProcessAsgiTransport(app))
    return app


def _catalog_cache(
    settings: Settings,
    owner: Assistant | Knowledge | None,
    caches: _CachePool,
) -> Cache | None:
    """按目录库号从共享池获取缓存客户端。Args: settings, owner, caches。"""
    if owner is None:
        return None
    shared = owner.settings.model_copy(
        update={"redis_db": settings.catalog_redis_db}
    )
    return caches.get(url=shared.url(), timeout_s=shared.redis_timeout_s)


def _assistant(
    settings: AssistantSettings | None,
    knowledge: KnowledgeSettings | None,
    clients: ModelClientsFactory,
    caches: _CachePool,
) -> Assistant | None:
    """按需构建助手容器，知识库停用时省略其读取地址。

    Args: settings, knowledge, clients, caches。
    """
    if settings is None:
        return None
    url = settings.knowledge_base_url if knowledge is not None else ""
    return build_assistant(
        settings.model_copy(
            update={"app_role": "api", "knowledge_base_url": url}
        ),
        model_clients=clients,
        cache=caches.get(
            url=settings.url(), timeout_s=settings.redis_timeout_s
        ),
    )


def _service_probes(surfaces: list[ApiSurface]) -> tuple[ReadinessProbe, ...]:
    """汇总并按模块前缀命名各子服务的就绪探针。Args: surfaces。"""
    return tuple(
        ReadinessProbe(
            name=f"{surface.prefix.rsplit('/', 1)[-1]}:{probe.name}",
            check=probe.check,
        )
        for surface in surfaces
        for probe in surface.readiness_probes
    )


def _configure(settings: Settings) -> None:
    """初始化服务日志配置。Args: settings。"""
    configure_logging(
        service=settings.app_name,
        role=settings.app_role,
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )


def _bind_modules(
    app: FastAPI, assistant: Assistant | None, knowledge: Knowledge | None
) -> None:
    """将模块容器与工作流指令绑定到应用状态。

    Args: app, assistant, knowledge。
    """
    if assistant is not None:
        app.state.workflow_instructions = load_instructions()
    app.state.assistant_container = assistant
    app.state.knowledge_container = knowledge
