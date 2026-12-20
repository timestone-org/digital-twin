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
from ai_server.model_runtime import ModelClientsFactory
from ai_server.settings import API_PREFIX, Settings
from knowledge_server.app import api_surface as knowledge_surface
from knowledge_server.container import Container as Knowledge
from knowledge_server.container import build_container as build_knowledge
from knowledge_server.settings import Settings as KnowledgeSettings
from lib.logging import configure_logging
from lib.web import ApiSurface, ReadinessProbe, Runtime, create_app


def build_app(
    settings: Settings,
    *,
    assistant: AssistantSettings | None,
    knowledge: KnowledgeSettings | None,
) -> FastAPI:
    """装配 HTTP 应用。Args: settings, assistant, knowledge。"""
    _configure(settings)
    model_clients = ModelClientsFactory()
    assistant_container = _assistant(assistant, knowledge, model_clients)
    knowledge_container = (
        build_knowledge(
            knowledge.model_copy(update={"app_role": "api"}),
            model_clients=model_clients,
            identity=(
                assistant_container.identity
                if assistant_container is not None
                else None
            ),
        )
        if knowledge is not None
        else None
    )
    catalog = build_catalog_container(
        settings, assistant_container or knowledge_container
    )
    surfaces: list[ApiSurface] = []
    if assistant_container is not None:
        surfaces.append(assistant_surface(assistant_container))
    if knowledge_container is not None:
        surfaces.append(knowledge_surface(knowledge_container))
    app = create_app(
        title="DigitalTwin AI",
        prefix=API_PREFIX,
        surfaces=surfaces,
        routers=(*CATALOG_ROUTERS, point_router),
        runtime=Runtime(
            lifespan_hooks=catalog.hooks(),
            readiness_probes=_service_probes(surfaces),
            drain_timeout_s=settings.app_drain_timeout_s,
        ),
    )
    _bind_modules(app, assistant_container, knowledge_container)
    app.state.catalog_container = catalog
    model_clients.bind_catalog(app)
    return app


def _assistant(
    settings: AssistantSettings | None,
    knowledge: KnowledgeSettings | None,
    clients: ModelClientsFactory,
) -> Assistant | None:
    """按需构建助手容器，知识库停用时省略其读取地址。

    Args: settings, knowledge, clients。
    """
    if settings is None:
        return None
    url = settings.knowledge_base_url if knowledge is not None else ""
    return build_assistant(
        settings.model_copy(
            update={"app_role": "api", "knowledge_base_url": url}
        ),
        model_clients=clients,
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
