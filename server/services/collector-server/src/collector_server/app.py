"""装配采集服务应用实例，仅暴露健康与就绪探针接口。"""

from fastapi import FastAPI

from collector_server.apps.collect.drivers.registry import (
    supports_startup_tcp_probe,
)
from collector_server.apps.collect.runtime.reachability import (
    unreachable_codes,
)
from collector_server.container import Container, build_container
from collector_server.settings import API_PREFIX, Settings
from lib.lifespan import LifespanHook
from lib.logging import configure_logging, get_logger
from lib.web import ReadinessProbe, Runtime, create_app

_logger = get_logger("collect.app")

SHUTDOWN_COMMAND_BUS = 10  # 停收新命令顺序
SHUTDOWN_PLAN_NOTIFICATIONS = 15  # 停计划通知顺序
SHUTDOWN_SUPERVISOR = 20  # 停会话管理顺序
SHUTDOWN_SINK = 30  # 停快照缓冲顺序
SHUTDOWN_ARCHIVE_BUFFER = 40  # 停归档缓冲顺序
SHUTDOWN_ARCHIVE_WRITER = 50  # 停归档写入顺序
SHUTDOWN_DATABASE = 90  # 关数据库顺序
SHUTDOWN_REDIS = 95  # 关 Redis 顺序

STARTUP_SELFCHECK = 10  # 启动自检顺序
STARTUP_ARCHIVE_WRITER = 15  # 起归档写入顺序
STARTUP_SINK = 20  # 起快照缓冲顺序
STARTUP_ARCHIVE_BUFFER = 25  # 起归档缓冲顺序
STARTUP_SUPERVISOR = 30  # 起会话管理顺序
STARTUP_PLAN_NOTIFICATIONS = 35  # 起计划通知顺序
STARTUP_COMMAND_BUS = 40  # 起命令总线顺序


def build_app(settings: Settings) -> FastAPI:
    """按给定配置构造采集服务应用实例。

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
        title="DigitalTwin Collector",
        prefix=API_PREFIX,
        runtime=Runtime(
            lifespan_hooks=hooks_of(container),
            readiness_probes=_probes(container),
            drain_timeout_s=settings.app_drain_timeout_s,
        ),
    )
    app.state.container = container
    return app


def hooks_of(container: Container) -> tuple[LifespanHook, ...]:
    """返回服务启停生命周期钩子列表。

    Args: container。
    """
    return (
        LifespanHook(
            name="startup_selfcheck",
            startup=lambda: selfcheck(container),
            startup_order=STARTUP_SELFCHECK,
        ),
        *_buffer_hooks(container),
        LifespanHook(
            name="supervisor",
            startup=container.supervisor.start,
            startup_order=STARTUP_SUPERVISOR,
            shutdown=container.supervisor.stop,
            shutdown_order=SHUTDOWN_SUPERVISOR,
        ),
        LifespanHook(
            name="plan_notifications",
            startup=container.plan_notifications.start,
            startup_order=STARTUP_PLAN_NOTIFICATIONS,
            shutdown=container.plan_notifications.stop,
            shutdown_order=SHUTDOWN_PLAN_NOTIFICATIONS,
        ),
        LifespanHook(
            name="command_bus",
            startup=container.consumer.start,
            startup_order=STARTUP_COMMAND_BUS,
            shutdown=container.consumer.stop,
            shutdown_order=SHUTDOWN_COMMAND_BUS,
        ),
        LifespanHook(
            name="database",
            shutdown=container.database.dispose,
            shutdown_order=SHUTDOWN_DATABASE,
        ),
        *_timeseries_shutdown_hooks(container),
        LifespanHook(
            name="redis",
            shutdown=lambda: _close_redis(container),
            shutdown_order=SHUTDOWN_REDIS,
        ),
    )


def _timeseries_shutdown_hooks(
    container: Container,
) -> tuple[LifespanHook, ...]:
    """返回独立时序存储连接池或客户端的关停钩子。

    Args: container。
    """
    if container.timeseries_client is not None:
        return (
            LifespanHook(
                name="timeseries_client",
                shutdown=container.timeseries_client.dispose,
                shutdown_order=SHUTDOWN_DATABASE,
            ),
        )
    if container.resolved_timeseries_database is container.database:
        return ()
    return (
        LifespanHook(
            name="timeseries_database",
            shutdown=container.resolved_timeseries_database.dispose,
            shutdown_order=SHUTDOWN_DATABASE,
        ),
    )


def _buffer_hooks(container: Container) -> tuple[LifespanHook, ...]:
    """返回快照与归档缓冲相关组件的启停钩子。

    Args: container。
    """
    return (
        LifespanHook(
            name="snapshot_sink",
            startup=container.sink.start,
            startup_order=STARTUP_SINK,
            shutdown=container.sink.stop,
            shutdown_order=SHUTDOWN_SINK,
        ),
        LifespanHook(
            name="archive_buffer",
            startup=container.archive.start,
            startup_order=STARTUP_ARCHIVE_BUFFER,
            shutdown=container.archive.stop,
            shutdown_order=SHUTDOWN_ARCHIVE_BUFFER,
        ),
        LifespanHook(
            name="archive_writer",
            startup=container.writer.start,
            startup_order=STARTUP_ARCHIVE_WRITER,
            shutdown=container.writer.stop,
            shutdown_order=SHUTDOWN_ARCHIVE_WRITER,
        ),
    )


def _timeseries_probes(container: Container) -> tuple[ReadinessProbe, ...]:
    """返回独立时序存储对应的就绪探针列表。

    Args: container。
    """
    if container.timeseries_client is not None:
        return (
            ReadinessProbe(
                name="timeseries",
                check=container.timeseries_client.ping,
            ),
        )
    if container.resolved_timeseries_database is container.database:
        return ()
    return (
        ReadinessProbe(
            name="timeseries",
            check=container.resolved_timeseries_database.ping,
        ),
    )


def _probes(container: Container) -> tuple[ReadinessProbe, ...]:
    """返回与主备身份无关的依赖就绪探针列表。

    Args: container。
    """
    return (
        ReadinessProbe(name="postgres", check=container.database.ping),
        *_timeseries_probes(container),
        ReadinessProbe(name="redis", check=container.redis.lease.ping),
    )


async def _close_redis(container: Container) -> None:
    """关闭服务持有的全部 Redis 连接。

    Args: container。
    """
    await container.redis.lease.close()
    await container.redis.snapshot.close()
    await container.redis.stream.close()
    await container.redis.transport.close()


async def selfcheck(container: Container) -> None:
    """执行启动依赖可达性、首份计划与工控网可达性自检。

    Args: container。
    """
    is_database_reachable = await container.database.ping()
    if container.timeseries_client is not None:
        is_timeseries_reachable = await container.timeseries_client.ping()
    elif container.resolved_timeseries_database is container.database:
        is_timeseries_reachable = is_database_reachable
    else:
        is_timeseries_reachable = (
            await container.resolved_timeseries_database.ping()
        )
    is_redis_reachable = await container.redis.lease.ping()
    await container.plan.refresh()
    _logger.info(
        "startup_selfcheck",
        "依赖自检",
        postgres=container.settings.postgres_target(),
        timeseries=container.settings.timeseries_target(),
        redis=container.settings.redis_target(),
        is_postgres_reachable=is_database_reachable,
        is_timeseries_reachable=is_timeseries_reachable,
        is_redis_reachable=is_redis_reachable,
        has_plan=container.plan.current is not None,
    )
    await _probe_plant(container)


async def _probe_plant(container: Container) -> None:
    """按首份采集计划探测数据源网络可达性。

    Args: container。
    """
    plan = container.plan.current
    if plan is None:
        _logger.error(
            "plan_missing", "启动时拿不到采集计划，采集将空转直到拿到为止"
        )
        return
    sources = tuple(
        source
        for source in plan.sources
        if supports_startup_tcp_probe(source.protocol)
    )
    unreachable = await unreachable_codes(sources)
    if unreachable:
        _logger.error(
            "plant_unreachable",
            "有数据源在工控网上连不通，检查网卡与路由",
            source_codes=sorted(unreachable),
            unreachable_count=len(unreachable),
            source_count=len(sources),
        )
