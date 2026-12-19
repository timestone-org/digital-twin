"""组合根：把配置拧成各个协作对象。装配只在这里发生，模块顶层不做副作用。"""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass

from collector_server.apps.collect import tuning
from collector_server.apps.collect.archive.buffer import (
    ArchiveBuffer,
    ArchiveOptions,
)
from collector_server.apps.collect.archive.writer import (
    ArchiveWriter,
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
)
from collector_server.commands import RedisCommandTransport
from collector_server.lease import RedisLease
from collector_server.settings import Settings
from collector_server.snapshot import RedisSnapshotStore
from collector_server.stream import RedisArchiveStream
from collectwire import PlanSource
from lib.cache import PubSub
from lib.db import Database, PoolProfile

# 预算表见 runtime-resilience §3.1：连 5s、读写 3s、浏览 10s
DRIVER_TIMEOUTS = DriverTimeouts()


@dataclass(frozen=True)
class RedisFaces:
    """Redis 上的四条窄面。装配与关停都按这一组走，漏关一条就是泄一个连接池。"""

    lease: RedisLease
    snapshot: RedisSnapshotStore
    stream: RedisArchiveStream
    transport: RedisCommandTransport


@dataclass(frozen=True)
class Container:
    """一个进程内的全部长生命周期对象。"""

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


def _build_database(settings: Settings) -> Database:
    return Database(
        dsn=settings.dsn(),
        profile=PoolProfile(
            pool_size=settings.postgres_pool_size,
            max_overflow=settings.postgres_pool_overflow,
            connect_timeout_s=settings.postgres_connect_timeout_s,
            statement_timeout_ms=settings.postgres_statement_timeout_ms,
            lock_timeout_ms=settings.postgres_lock_timeout_ms,
        ),
        search_path=settings.postgres_schema,
    )


def _state_reporters(
    database: Database, lease: RedisLease, instance: str
) -> Callable[[], SourceStateService]:
    """每个会话绑定建立时的租约。Args: database, lease, instance。"""

    def bind() -> SourceStateService:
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
    """造一个「按计划里的数据源产出会话」的工厂。

    Args: settings, plan, sink, archive, state。
    """

    limiters: dict[str, RequestLimiter] = {
        "http": asyncio.Semaphore(settings.http_max_concurrent_requests),
        "plc": asyncio.Semaphore(settings.plc_max_concurrent_requests),
    }

    def build(source: PlanSource) -> SourceSession:
        session = SourceSession(
            source=source,
            driver=create_driver(
                source.protocol,
                _connection_of(source, settings, limiters),
                opcua_pki_dir=settings.opcua_pki_dir,
            ),
            # 一条读数并联进快照与归档两条支线（COLLECT_DESIGN.md §4.3 的 ②③）
            sink=fan_out(
                sink.sink_for(source.source_id),
                archive.sink_for(source.source_id),
            ),
            # 会话预算在**建会话时**现取：运行参数改了，已建立的会话继续用
            # 旧值，下次重连才换——这正是「下次重连生效」档的语义
            options=_session_options(settings, plan),
            reporter=state(),
        )

        def invalidate(point_code: str) -> None:
            sink.invalidate_point(source.source_id, point_code)
            archive.invalidate_point(source.source_id, point_code)

        session.bind_point_invalidation(invalidate)
        return session

    return build


def _connection_of(
    source: PlanSource, settings: Settings, limiters: dict[str, RequestLimiter]
) -> DriverConnection:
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
    """一条会话的时间预算：计划覆盖值优先，环境变量兜底。

    Args: settings, plan。
    """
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
    """计划的取数与本地比对。

    Args: settings。
    """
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
    """总控与它持有租约时负责收尾的快照窗口。"""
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
    """归档缓冲：准入靠计划里的逐点位参数，落 Stream 靠 `stream`。

    Args: settings, stream, plan。
    """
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
    """Redis 上的四条窄面，各自一个连接池。

    Args: settings。
    """
    redis_url = settings.url()
    lease = RedisLease(
        url=redis_url,
        key=LEASE_KEY,
        token=settings.app_instance,
        ttl_s=LEASE_TTL_S,
        timeout_s=settings.redis_timeout_s,
    )
    return RedisFaces(
        lease=lease,
        snapshot=RedisSnapshotStore(
            url=redis_url, lease=lease, timeout_s=settings.redis_timeout_s
        ),
        stream=RedisArchiveStream(
            url=redis_url, timeout_s=settings.redis_timeout_s
        ),
        transport=RedisCommandTransport(
            url=redis_url, lease=lease, timeout_s=settings.redis_timeout_s
        ),
    )


def _build_writer(
    settings: Settings,
    stream: RedisArchiveStream,
    database: Database,
    plan: PlanStore,
) -> ArchiveWriter:
    """落库端：Stream → TimescaleDB，写成功才删条目。

    Args: settings, stream, database, plan。
    """
    return ArchiveWriter(
        stream=stream,
        store=PointHistoryService(
            database=database, batch_rows=settings.archive_batch_rows
        ),
        options=WriterOptions(flush_interval_ms=settings.archive_flush_ms),
        plan=plan,
    )


def _command_options(settings: Settings) -> CommandOptions:
    """提取命令处理所需的部署参数。Args: settings。"""
    return CommandOptions(
        block_s=settings.command_block_s,
        reply_ttl_s=settings.command_reply_ttl_s,
        opcua_pki_dir=settings.opcua_pki_dir,
    )


def build_container(settings: Settings) -> Container:
    """按配置装配容器。

    Args: settings。
    """
    database = _build_database(settings)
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
    writer = _build_writer(settings, redis.stream, database, plan)
    writer.bind_leadership(supervisor)
    return Container(
        settings=settings,
        database=database,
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
