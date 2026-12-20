"""装配 opcua-server 的 FastAPI 应用实例。"""

from fastapi import FastAPI

from lib.lifespan import LifespanHook
from lib.logging import configure_logging, get_logger
from lib.web import ReadinessProbe, Runtime, create_app
from opcua_server.apps.instance.api import ROUTERS
from opcua_server.apps.instance.services import publish_params
from opcua_server.container import Container, build_container
from opcua_server.settings import API_PREFIX, Settings

_logger = get_logger("opcua.app")


def build_app(settings: Settings) -> FastAPI:
    """按配置构建 FastAPI 应用实例。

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
    app = create_app(
        title="DigitalTwin OPC UA Server",
        prefix=API_PREFIX,
        routers=ROUTERS,
        runtime=Runtime(
            lifespan_hooks=_hooks(container),
            readiness_probes=_probes(container),
            drain_timeout_s=settings.app_drain_timeout_s,
        ),
    )
    app.state.container = container
    return app


def _hooks(container: Container) -> tuple[LifespanHook, ...]:
    """汇总应用启停生命周期钩子。

    Args: container。
    """
    return (*_startup_hooks(container), *_shutdown_hooks(container))


def _startup_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构建应用启动阶段生命周期钩子。

    Args: container。
    """
    return (
        LifespanHook(
            name="startup_selfcheck",
            startup=lambda: _selfcheck(container),
            startup_order=10,
        ),
        LifespanHook(
            name="autostart_instances",
            startup=container.instances.autostart,
            startup_order=20,
        ),
        LifespanHook(
            name="topic_reconcile",
            startup=lambda: _reconcile(container),
            startup_order=30,
        ),
        LifespanHook(
            name="publish_settings",
            startup=lambda: publish_params.restore(container),
            startup_order=35,
        ),
        LifespanHook(
            name="value_publisher",
            startup=container.values.start,
            startup_order=40,
            shutdown=container.values.stop,
            shutdown_order=10,
        ),
    )


def _shutdown_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构建应用关停阶段生命周期钩子。

    Args: container。
    """
    return (
        LifespanHook(
            name="opcua_instances",
            shutdown=container.supervisor.stop_all,
            shutdown_order=5,
        ),
        LifespanHook(
            name="realtime",
            shutdown=container.realtime.close,
            shutdown_order=20,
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


def _probes(container: Container) -> tuple[ReadinessProbe, ...]:
    """构建服务就绪探针列表。

    Args: container。
    """
    return (
        ReadinessProbe(name="postgres", check=container.database.ping),
        ReadinessProbe(name="redis", check=container.cache.ping),
    )


async def _selfcheck(container: Container) -> None:
    """执行启动期依赖自检并记录检查结果。

    Args: container。
    """
    settings = container.settings
    database_ok = await container.database.ping()
    cache_ok = await container.cache.ping()
    pool = settings.ports()
    if database_ok and cache_ok:
        _logger.info(
            "startup_selfcheck_passed",
            "依赖自检通过",
            postgres=settings.postgres_target(),
            port_pool=settings.port_pool,
            port_pool_size=len(pool),
            max_instances=settings.max_instances,
        )
        return
    _logger.error(
        "startup_selfcheck_failed",
        "依赖不可达，服务将保持未就绪",
        postgres_ok=database_ok,
        redis_ok=cache_ok,
    )


async def _reconcile(container: Container) -> None:
    """对账实时主题与当前实例状态。

    Args: container。
    """
    declared, revoked = await container.reconciler.reconcile()
    if declared or revoked:
        _logger.warning(
            "topics_drifted",
            "主题与实例表曾经漂移，已对齐",
            declared=declared,
            revoked=revoked,
        )
