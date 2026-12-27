"""提供采集服务的依赖装配与容器构建入口。"""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass

from redis.asyncio import Redis

from collector_server.apps.collect import tuning
from collector_server.apps.collect.archive.buffer import (
    ArchiveBuffer,
    ArchiveOptions,
)
from collector_server.apps.collect.archive.writer import (
    ArchiveWriter,
    HistoryStore,
    WriterOptions,
)
from collector_server.apps.collect.bus.consumer import (
    CommandConsumer,
    CommandOptions,
)
from collector_server.apps.collect.drivers.base import (
    DriverConnection,
    DriverTimeouts,
    RequestLimiter,
)
from collector_server.apps.collect.drivers.registry import create_driver
from collector_server.apps.collect.plan.adapt import to_connection
from collector_server.apps.collect.plan.client import PlanClient
from collector_server.apps.collect.plan.notifications import PlanNotifications
from collector_server.apps.collect.plan.store import PlanStore
from collector_server.apps.collect.runtime.session import (
    SessionOptions,
    SourceSession,
)
from collector_server.apps.collect.runtime.sink import SnapshotSink, fan_out
from collector_server.apps.collect.runtime.supervisor import (
    LEASE_KEY,
    LEASE_TTL_S,
    CollectSupervisor,
    SessionBuilder,
    SnapshotLifecycle,
    SupervisorOptions,
)
from collector_server.apps.collect.services import (
    PointHistoryService,
    SourceStateService,
    TdenginePointHistoryStore,
)
from collector_server.commands import RedisCommandTransport
from collector_server.lease import RedisLease
from collector_server.redis_client import open_redis
from collector_server.settings import DB_SCHEMA, Settings
from collector_server.snapshot import RedisSnapshotStore
from collector_server.stream import RedisArchiveStream
from collectwire import PlanSource
from lib.cache import PubSub
from lib.db import AsyncTdengineClient, Database

DRIVER_TIMEOUTS = DriverTimeouts()  # 协议驱动默认超时预算


@dataclass(frozen=True)
class RedisFaces:
    """汇总进程内共享的四类缓存与消息客户端接口。"""

    client: Redis
    lease: RedisLease
    snapshot: RedisSnapshotStore
    stream: RedisArchiveStream
    transport: RedisCommandTransport

    async def close(self) -> None:
        """关闭共享 Redis 客户端连接资源。"""
        await self.client.aclose()


@dataclass(frozen=True)
class Container:
    """汇总采集进程运行所需的全部长生命周期对象。"""

    settings: Settings
    database: Database
    redis: RedisFaces
    plan: PlanStore
    sink: SnapshotSink
    archive: ArchiveBuffer
    writer: ArchiveWriter
    supervisor: CollectSupervisor
    plan_notifications: PlanNotifications
    consumer: CommandConsumer
    timeseries_database: Database | None = None
    timeseries_client: AsyncTdengineClient | None = None

    @property
    def resolved_timeseries_database(self) -> Database:
        """返回采集归档写入使用的 SQLAlchemy 时序数据库连接池。"""
        return self.timeseries_database or self.database


def _build_database(settings: Settings) -> Database:
    """根据配置构建关系数据库连接池管理器。Args: settings。"""
    return Database(
        dsn=settings.dsn(),
        profile=settings.db_pool_profile(),
        search_path=settings.db_schema,
        schema_translate_map=settings.db_schema_translate_map((DB_SCHEMA,)),
    )


def _build_timeseries_database(
    settings: Settings, relational: Database
) -> Database | None:
    """按配置返回独立时序数据库连接池，非 SQLAlchemy 引擎返回空。

    Args: settings, relational。
    """
    if not settings.timeseries_adapter().has_sqlalchemy_engine:
        return None
    if not settings.has_dedicated_timeseries_db():
        return relational
    return Database(
        dsn=settings.timeseries_dsn(),
        profile=settings.timeseries_pool_profile(),
        search_path=f"{settings.timeseries_schema},public",
    )


def _build_timeseries_client(
    settings: Settings,
) -> AsyncTdengineClient | None:
    """按配置构建异步 TDengine 客户端，其余引擎返回空。Args: settings。"""
    if settings.timeseries_engine != "tdengine":
        return None
    return AsyncTdengineClient(
        dsn=settings.timeseries_dsn(),
        profile=settings.timeseries_pool_profile(),
    )


def _state_reporters(
    database: Database, lease: RedisLease, instance: str
) -> Callable[[], SourceStateService]:
    """创建绑定当前租约的数据源运行态上报工厂。

    Args: database, lease, instance。
    """

    def bind() -> SourceStateService:
        """创建绑定当前租约与实例标识的运行态上报服务。"""
        return SourceStateService(
            database=database, instance=instance, lease=lease
        )

    return bind


def _build_session_builder(
    settings: Settings,
    plan: PlanStore,
    sink: SnapshotSink,
    archive: ArchiveBuffer,
    state: Callable[[], SourceStateService],
) -> SessionBuilder:
    """构建按采集计划创建数据源会话的工厂函数。

    Args: settings, plan, sink, archive, state。
    """

    limiters: dict[str, RequestLimiter] = {
        "http": asyncio.Semaphore(settings.http_max_concurrent_requests),
        "plc": asyncio.Semaphore(settings.plc_max_concurrent_requests),
    }

    def build(source: PlanSource) -> SourceSession:
        """为指定数据源创建采集会话并绑定点位失效回调。Args: source。"""
        session = SourceSession(
            source=source,
            driver=create_driver(
                source.protocol,
                _connection_of(source, settings, limiters),
                opcua_pki_dir=settings.opcua_pki_dir,
            ),
            sink=fan_out(
                sink.sink_for(source.source_id),
                archive.sink_for(source.source_id),
            ),
            options=_session_options(settings, plan),
            reporter=state(),
        )

        def invalidate(point_code: str) -> None:
            """在快照与归档通道中使指定点位失效。Args: point_code。"""
            sink.invalidate_point(source.source_id, point_code)
            archive.invalidate_point(source.source_id, point_code)

        session.bind_point_invalidation(invalidate)
        return session

    return build


def _connection_of(
    source: PlanSource, settings: Settings, limiters: dict[str, RequestLimiter]
) -> DriverConnection:
    """根据数据源协议与安全配置构建驱动连接参数。

    Args: source, settings, limiters。
    """
    is_http = source.protocol == "http"
    endpoints = (
        settings.http_allowed_endpoints
        if is_http
        else settings.plc_allowed_endpoints
    )
    return to_connection(
        source,
        DRIVER_TIMEOUTS,
        limiters["http" if is_http else "plc"],
        is_network_access_enabled=(
            settings.http_read_enabled if is_http else settings.plc_read_enabled
        ),
        allowed_endpoints=frozenset(
            target.strip() for target in endpoints.split(",") if target.strip()
        ),
    )


def _session_options(settings: Settings, plan: PlanStore) -> SessionOptions:
    """解析会话运行参数并按计划覆盖值与默认配置取值。Args: settings, plan。"""
    heartbeat = tuning.float_param(
        plan.current, tuning.SECTION_COLLECT, tuning.KEY_HEARTBEAT_S
    )
    backoff = tuning.float_param(
        plan.current, tuning.SECTION_COLLECT, tuning.KEY_MAX_BACKOFF_S
    )
    return SessionOptions(
        heartbeat_interval_s=(
            heartbeat
            if heartbeat is not None
            else settings.heartbeat_interval_s
        ),
        max_backoff_s=(
            backoff if backoff is not None else settings.reconnect_max_backoff_s
        ),
        timeouts=DRIVER_TIMEOUTS,
    )


def _build_plan(settings: Settings) -> PlanStore:
    """构建采集计划拉取与本地存储对象。Args: settings。"""
    return PlanStore(
        fetcher=PlanClient(
            base_url=settings.platform_base_url,
            service_key=settings.edge_service_key.get_secret_value(),
            timeout_s=settings.plan_timeout_s,
        )
    )


def _build_supervisor(
    settings: Settings,
    lease: RedisLease,
    plan: PlanStore,
    builder: SessionBuilder,
    sink: SnapshotSink,
) -> CollectSupervisor:
    """构建采集主控协调器并绑定快照收尾回调。

    Args: settings, lease, plan, builder, sink。
    """
    return CollectSupervisor(
        lease=lease,
        plan=plan,
        builder=builder,
        options=SupervisorOptions(
            plan_refresh_interval_s=settings.plan_refresh_interval_s,
            snapshot=SnapshotLifecycle(
                discard=sink.discard_windows,
                flush=sink.flush_once,
            ),
        ),
    )


def _build_archive(
    settings: Settings, stream: RedisArchiveStream, plan: PlanStore
) -> ArchiveBuffer:
    """构建归档缓冲组件及其运行配置。Args: settings, stream, plan。"""
    return ArchiveBuffer(
        stream=stream,
        plan=plan,
        options=ArchiveOptions(
            flush_interval_ms=settings.flush_interval_ms,
            max_rows=settings.archive_buffer_max,
            batch_rows=settings.archive_batch_rows,
            stream_maxlen=settings.archive_stream_maxlen,
            is_enabled=settings.archive_enabled,
        ),
    )


def _build_redis(settings: Settings) -> RedisFaces:
    """构建共享同一连接池的租约、快照、归档流与命令总线客户端集合。

    Args: settings。
    """
    client = open_redis(settings.url(), timeout_s=settings.redis_timeout_s)
    lease = RedisLease(
        client=client,
        key=LEASE_KEY,
        token=settings.app_instance,
        ttl_s=LEASE_TTL_S,
    )
    return RedisFaces(
        client=client,
        lease=lease,
        snapshot=RedisSnapshotStore(client=client, lease=lease),
        stream=RedisArchiveStream(client=client),
        transport=RedisCommandTransport(client=client, lease=lease),
    )


def _build_history_store(
    settings: Settings,
    timeseries_database: Database | None,
    timeseries_client: AsyncTdengineClient | None,
) -> HistoryStore:
    """按所选时序数据库引擎构造对应的历史归档写入存储。

    Args: settings, timeseries_database, timeseries_client。
    """
    if timeseries_client is not None:
        return TdenginePointHistoryStore(
            client=timeseries_client,
            batch_rows=settings.archive_batch_rows,
        )
    if timeseries_database is None:
        raise RuntimeError(
            f"不支持的时序数据库引擎：{settings.timeseries_engine}"
        )
    return PointHistoryService(
        database=timeseries_database,
        batch_rows=settings.archive_batch_rows,
    )


def _build_writer(
    settings: Settings,
    stream: RedisArchiveStream,
    store: HistoryStore,
    plan: PlanStore,
) -> ArchiveWriter:
    """构建归档持久化写入器。Args: settings, stream, store, plan。"""
    return ArchiveWriter(
        stream=stream,
        store=store,
        options=WriterOptions(flush_interval_ms=settings.archive_flush_ms),
        plan=plan,
    )


def _command_options(settings: Settings) -> CommandOptions:
    """提取命令消费所需的运行时参数配置。Args: settings。"""
    return CommandOptions(
        block_s=settings.command_block_s,
        reply_ttl_s=settings.command_reply_ttl_s,
        opcua_pki_dir=settings.opcua_pki_dir,
    )


def build_container(settings: Settings) -> Container:
    """按运行配置装配并返回采集服务容器。Args: settings。"""
    database = _build_database(settings)
    timeseries_database = _build_timeseries_database(settings, database)
    timeseries_client = _build_timeseries_client(settings)
    redis = _build_redis(settings)
    plan = _build_plan(settings)
    sink = SnapshotSink(
        store=redis.snapshot,
        interval_ms=settings.flush_interval_ms,
        ttl_s=settings.snapshot_ttl_s,
        plan=plan,
    )
    archive = _build_archive(settings, redis.stream, plan)
    state = _state_reporters(database, redis.lease, settings.app_instance)
    supervisor = _build_supervisor(
        settings,
        redis.lease,
        plan,
        _build_session_builder(settings, plan, sink, archive, state),
        sink,
    )
    archive.bind_liveness(supervisor)
    sink.bind_liveness(supervisor)
    store = _build_history_store(
        settings, timeseries_database, timeseries_client
    )
    writer = _build_writer(settings, redis.stream, store, plan)
    writer.bind_leadership(supervisor)
    return Container(
        settings=settings,
        database=database,
        timeseries_database=timeseries_database,
        timeseries_client=timeseries_client,
        redis=redis,
        plan=plan,
        sink=sink,
        archive=archive,
        writer=writer,
        supervisor=supervisor,
        plan_notifications=PlanNotifications(
            pubsub=PubSub(
                url=settings.url(), timeout_s=settings.redis_timeout_s
            ),
            channel=settings.plan_channel,
            refresh=supervisor.request_plan_refresh,
        ),
        consumer=CommandConsumer(
            transport=redis.transport,
            locator=supervisor,
            options=_command_options(settings),
        ),
    )
