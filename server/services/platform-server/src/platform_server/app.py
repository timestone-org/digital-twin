"""装配本服务的 FastAPI 应用实例。"""

import asyncio

from fastapi import FastAPI

from lib.lifespan import LifespanHook
from lib.logging import configure_logging, get_logger
from lib.web import ReadinessProbe, Runtime, create_app
from platform_server.apps.ai_gateway.api import install_gateway
from platform_server.apps.assets.api import ROUTERS as ASSET_ROUTERS
from platform_server.apps.collect.api import ROUTERS as COLLECT_ROUTERS
from platform_server.apps.dashboard.api import ROUTERS as DASHBOARD_ROUTERS
from platform_server.apps.dataset.api import ROUTERS as DATASET_ROUTERS
from platform_server.apps.dataset.services import register_provider
from platform_server.apps.hvac.api import ROUTERS as HVAC_ROUTERS
from platform_server.apps.mcp.api import router as mcp_router
from platform_server.apps.mcp.external_services import ExternalSchemaCache
from platform_server.apps.mcp.gateway import build_mcp_http_client
from platform_server.apps.modeling.api import ROUTERS as MODELING_ROUTERS
from platform_server.apps.modeling.api.modeling_commands import (
    handle_command_pending,
)
from platform_server.apps.modeling.api.open_models import (
    handle_model_rate_limit,
)
from platform_server.apps.modeling.command_errors import (
    CommandPending,
    ModelingRateLimited,
)
from platform_server.apps.modeling.services.model_provider import (
    ModelingAnalysisProvider,
)
from platform_server.apps.report.api import ROUTERS as REPORT_ROUTERS
from platform_server.apps.runtime_params.api import (
    ROUTERS as RUNTIME_PARAM_ROUTERS,
)
from platform_server.container import Container, build_container
from platform_server.settings import API_PREFIX, Settings

_logger = get_logger("platform.app")


def build_app(settings: Settings) -> FastAPI:
    """按配置构建 FastAPI 应用实例。Args: settings。"""
    configure_logging(
        service=settings.app_name,
        role=settings.app_role,
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    container = build_container(settings)
    mcp_http_client = build_mcp_http_client(str(settings.mcp_edge_url))
    mcp_http_hook = LifespanHook(
        name="mcp_http_client",
        shutdown=mcp_http_client.aclose,
        shutdown_order=97,
    )
    app = create_app(
        title="DigitalTwin Platform Server",
        prefix=API_PREFIX,
        routers=(
            mcp_router,
            *RUNTIME_PARAM_ROUTERS,
            *HVAC_ROUTERS,
            *DASHBOARD_ROUTERS,
            *COLLECT_ROUTERS,
            *DATASET_ROUTERS,
            *MODELING_ROUTERS,
            *ASSET_ROUTERS,
            *REPORT_ROUTERS,
        ),
        runtime=Runtime(
            lifespan_hooks=(*_hooks(container), mcp_http_hook),
            readiness_probes=_probes(container),
            drain_timeout_s=settings.app_drain_timeout_s,
        ),
    )
    register_provider(
        ModelingAnalysisProvider(
            store=container.object_store,
            inference=container.model_inference,
        )
    )
    app.add_exception_handler(CommandPending, handle_command_pending)
    app.add_exception_handler(ModelingRateLimited, handle_model_rate_limit)
    app.state.mcp_preview_slots = asyncio.Semaphore(2)
    app.state.mcp_http_client = mcp_http_client
    app.state.mcp_external_cache = ExternalSchemaCache()
    app.state.container = container
    install_gateway(app)
    return app


def _hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构建应用生命周期钩子集合。Args: container。"""
    return (
        LifespanHook(
            name="startup_selfcheck",
            startup=lambda: _selfcheck(container),
            startup_order=10,
        ),
        _backfill_hook(container),
        _recompute_hook(container),
        *(
            LifespanHook(
                name=step.name,
                shutdown=step.action,
                shutdown_order=step.order,
            )
            for step in container.close_steps()
        ),
    )


def _backfill_hook(container: Container) -> LifespanHook:
    """构建历史回填任务关停钩子。Args: container。"""
    runner = container.dataset.backfill

    async def shutdown() -> None:
        """停止并等待历史回填任务收尾。"""
        runner.stop()
        await runner.drain(container.settings.app_drain_timeout_s)

    return LifespanHook(
        name="dataset_backfill", shutdown=shutdown, shutdown_order=96
    )


def _recompute_hook(container: Container) -> LifespanHook:
    """构建重算任务关停钩子。Args: container。"""
    runner = container.dataset.recompute

    async def shutdown() -> None:
        """等待在途重算任务收尾。"""
        await runner.drain(container.settings.app_drain_timeout_s)

    return LifespanHook(
        name="dataset_recompute", shutdown=shutdown, shutdown_order=96
    )


def _probes(container: Container) -> tuple[ReadinessProbe, ...]:
    """构建应用就绪探针集合。Args: container。"""
    probes: list[ReadinessProbe] = [
        ReadinessProbe(name="postgres", check=container.database.ping)
    ]
    if container.timeseries_client is not None:
        probes.append(
            ReadinessProbe(
                name="timeseries",
                check=container.timeseries_client.ping,
            )
        )
    elif container.resolved_timeseries_database is not container.database:
        probes.append(
            ReadinessProbe(
                name="timeseries",
                check=container.resolved_timeseries_database.ping,
            )
        )
    if container.vector_milvus_client is not None:
        probes.append(
            ReadinessProbe(
                name="vector",
                check=container.vector_milvus_client.ping,
            )
        )
    elif container.resolved_vector_database is not container.database:
        probes.append(
            ReadinessProbe(
                name="vector",
                check=container.resolved_vector_database.ping,
            )
        )
    return tuple(probes)


async def _selfcheck(container: Container) -> None:
    """检查核心、独立存储层与外部依赖可达性并记录结果。Args: container。"""
    settings = container.settings
    if await container.database.ping():
        _logger.info(
            "startup_selfcheck_passed",
            "依赖自检通过",
            postgres=settings.db_target(),
        )
    else:
        _logger.error(
            "startup_selfcheck_failed",
            "数据库不可达，服务将保持未就绪",
            postgres=settings.db_target(),
        )
    if (
        container.timeseries_client is not None
        and not await container.timeseries_client.ping()
    ) or (
        container.timeseries_client is None
        and container.resolved_timeseries_database is not container.database
        and not await container.resolved_timeseries_database.ping()
    ):
        _logger.error(
            "startup_timeseries_selfcheck_failed",
            "独立时序库不可达，服务将保持未就绪",
            timeseries=settings.timeseries_target(),
        )
    if (
        container.vector_milvus_client is not None
        and not await container.vector_milvus_client.ping()
    ) or (
        container.vector_milvus_client is None
        and container.vector_database is not None
        and container.vector_database is not container.database
        and not await container.vector_database.ping()
    ):
        _logger.error(
            "startup_vector_selfcheck_failed",
            "独立向量库不可达，服务将保持未就绪",
            vector=settings.vector_target(),
        )
    await _selfcheck_ac_source(container)


async def _selfcheck_ac_source(container: Container) -> None:
    """检查外部只读数据源可达性并记录结果。Args: container。"""
    target = container.settings.sqlserver_target()
    if await container.ac_source.ping():
        _logger.info(
            "ac_source_selfcheck_passed", "外部只读数据源可达", ac_source=target
        )
        return
    _logger.warning(
        "ac_source_selfcheck_failed",
        "外部只读数据源不可达，空调数据面将返回 503",
        ac_source=target,
    )
