"""装配 realtime-hub 的 FastAPI 应用实例。"""

from fastapi import FastAPI

from lib.lifespan import LifespanHook
from lib.logging import configure_logging, get_logger
from lib.web import ReadinessProbe, Runtime, create_app
from realtime_hub.apps.channel.api import ROUTERS
from realtime_hub.container import Container, build_container
from realtime_hub.settings import API_PREFIX, Settings

_logger = get_logger("realtime.app")


def build_app(settings: Settings) -> FastAPI:
    """按配置构造 FastAPI 应用实例。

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
        title="DigitalTwin Realtime Hub",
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
    """构造应用启停生命周期钩子列表。

    Args: container。
    """
    return (
        _channel_hooks(container)
        + _client_hooks(container)
        + _store_hooks(container)
    )


def _channel_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构造通道相关的生命周期钩子。

    Args: container。
    """
    return (
        LifespanHook(
            name="drop_stale_subscriptions",
            startup=lambda: _drop_stale(container),
            startup_order=10,
        ),
        LifespanHook(
            name="fanout",
            startup=container.fanout.start,
            startup_order=20,
            shutdown=container.fanout.stop,
            shutdown_order=5,
        ),
        LifespanHook(
            name="public_sweeper",
            startup=container.sweeper.start,
            startup_order=30,
            shutdown=container.sweeper.stop,
            shutdown_order=6,
        ),
        LifespanHook(
            name="connections",
            shutdown=container.connections.close_all,
            shutdown_order=10,
        ),
    )


def _client_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构造外部 HTTP 客户端的生命周期钩子。

    Args: container。
    """
    return (
        LifespanHook(
            name="user_codes",
            shutdown=container.user_codes.close,
            shutdown_order=20,
        ),
        LifespanHook(
            name="code_catalog",
            shutdown=container.code_catalog.close,
            shutdown_order=20,
        ),
    )


def _store_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """构造外部存储资源的生命周期钩子。

    Args: container。
    """
    return (
        LifespanHook(
            name="pubsub",
            shutdown=container.pubsub.close,
            shutdown_order=80,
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
    """构造应用就绪探针列表。

    Args: container。
    """
    return (
        ReadinessProbe(name="postgres", check=container.database.ping),
        ReadinessProbe(name="redis", check=container.cache.ping),
    )


async def _drop_stale(container: Container) -> None:
    """清理本副本遗留的订阅记录。

    Args: container。
    """
    dropped = await container.journal.drop_replica()
    _logger.info(
        "stale_subscriptions_dropped",
        "清掉了本副本上次残留的订阅",
        replica=container.replica,
        dropped=dropped,
    )
