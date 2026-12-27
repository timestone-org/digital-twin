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
            *HVAC_ROUTERS,
            *DASHBOARD_ROUTERS,
            *COLLECT_ROUTERS,
            *DATASET_ROUTERS,
            *MODELING_ROUTERS,
            *RUNTIME_PARAM_ROUTERS,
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
        *_client_hooks(container),
        *_http_hooks(container),
        *_pool_hooks(container),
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


def _client_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构建客户端与租约资源的关停钩子集合。Args: container。"""
    return (
        LifespanHook(
            name="model_inference",
            shutdown=container.model_inference.close,
            shutdown_order=96,
        ),
        LifespanHook(
            name="stream",
            shutdown=container.stream.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="cache",
            shutdown=container.cache.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="command_bus",
            shutdown=container.command_transport.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="pubsub",
            shutdown=container.pubsub.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="snapshots",
            shutdown=container.snapshots.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="lease",
            shutdown=container.lease.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="ac_publish_lease",
            shutdown=container.ac_publish_lease.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="ac_daily_lease",
            shutdown=container.ac_daily_lease.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="dataset_lease",
            shutdown=container.dataset.lease.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="dataset_retention_lease",
            shutdown=container.dataset.retention_lease.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="modeling_retention_lease",
            shutdown=container.modeling_retention_lease.close,
            shutdown_order=97,
        ),
        *(
            ()
            if container.report_scheduler_lease is None
            else (
                LifespanHook(
                    name="report_scheduler_lease",
                    shutdown=container.report_scheduler_lease.close,
                    shutdown_order=97,
                ),
            )
        ),
    )


def _http_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构建内部 HTTP 客户端的关停钩子集合。Args: container。"""
    ai = container.ai
    return (
        LifespanHook(
            name="realtime",
            shutdown=container.realtime.close,
            shutdown_order=97,
        ),
        LifespanHook(
            name="opcua",
            shutdown=container.nodes.close,
            shutdown_order=97,
        ),
        *(
            ()
            if ai is None
            else (
                LifespanHook(
                    name="ai",
                    shutdown=ai.close,
                    shutdown_order=97,
                ),
            )
        ),
    )


def _optional_pool_hooks(container: Container) -> list[LifespanHook]:
    """构建可选独立数据库与专用存储客户端的关停钩子列表。Args: container。"""
    extra: list[LifespanHook] = []
    for name, client in (
        ("history_tdengine_client", container.history_tdengine_client),
        ("timeseries_client", container.timeseries_client),
        ("vector_milvus_client", container.vector_milvus_client),
    ):
        if client is not None:
            extra.append(
                LifespanHook(
                    name=name, shutdown=client.dispose, shutdown_order=99
                )
            )
    for name, database in (
        ("state_database", container.state_database),
        ("timeseries_database", container.timeseries_database),
        ("vector_database", container.vector_database),
    ):
        if database is not None and database is not container.database:
            extra.append(
                LifespanHook(
                    name=name, shutdown=database.dispose, shutdown_order=99
                )
            )
    return extra


def _pool_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构建数据源与数据库连接池的关停钩子集合。Args: container。"""
    history_hooks = (
        ()
        if container.history_database is None
        else (
            LifespanHook(
                name="history_database",
                shutdown=container.history_database.dispose,
                shutdown_order=99,
            ),
        )
    )
    return (
        LifespanHook(
            name="ac_source",
            shutdown=container.ac_source.dispose,
            shutdown_order=98,
        ),
        *history_hooks,
        LifespanHook(
            name="viewer_database",
            shutdown=container.viewer_database.dispose,
            shutdown_order=99,
        ),
        *_optional_pool_hooks(container),
        LifespanHook(
            name="database",
            shutdown=container.database.dispose,
            shutdown_order=99,
        ),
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
