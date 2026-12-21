"""装配平台服务运行时依赖的组合根。"""

from dataclasses import dataclass, replace
from datetime import tzinfo
from zoneinfo import ZoneInfo

from lib.cache import Cache, PubSub
from lib.db import Database, PoolProfile, ReadOnlySqlSource, SourceProfile
from lib.idempotency import IdempotencyStore
from lib.objectstore import ObjectStore, create_object_store
from lib.stream import RedisStream
from lib.utils.ids import uuid7
from platform_server.ai_client import AiClient
from platform_server.apps.assets.services.compress_worker import (
    COMPRESS_BLOCK_MS,
)
from platform_server.apps.collect.crud import HistorySource
from platform_server.apps.collect.services import (
    CommandBus,
    CredentialCipher,
    DatabasePointCatalog,
    PlanNotifier,
    ReadOnlyHistorySource,
    RedisCommandTransport,
    RedisSnapshotSource,
    SnapshotSource,
    SubscriptionWatchers,
)
from platform_server.apps.dashboard.services import (
    SUBSCRIPTION_SCHEMA,
    ModuleCatalog,
    PointCatalog,
    ReadOnlyViewerSource,
    SubscriptionViewers,
    load_module_catalog,
)
from platform_server.apps.dataset.services import (
    RECOMPUTE_STATE_PREFIX,
    BackfillJobs,
    BackfillRunner,
    DatasetDirtyLog,
    DatasetLatestCache,
    RecomputeRunner,
)
from platform_server.apps.dataset.services.watchers import DatasetWatchers
from platform_server.apps.modeling.services.inference_pool import InferencePool
from platform_server.apps.runtime_params.services import param_service
from platform_server.lease import Lease, RedisLease
from platform_server.opcua import OpcuaClient
from platform_server.realtime import RealtimeClient
from platform_server.settings import Settings
from timeseries import HISTORY_SCHEMA

STREAM_READ_MARGIN_S = 2.0  # 流读取超时余量秒数
PUBLISHER_LEASE_KEY = "platform:publisher:leader"  # 大屏发布单活租约键
AC_PUBLISH_LEASE_KEY = "platform:ac-publish:leader"  # 预测下发单活租约键
AC_DAILY_LEASE_KEY = "platform:ac-startup-daily:leader"  # 日增量单活租约键
DATASET_LEASE_KEY = "platform:dataset-collect:leader"  # 台账采集单活租约键
# 台账保留期清理单活租约键
DATASET_RETENTION_LEASE_KEY = "platform:dataset-retention:leader"
# 建模保留期清理单活租约键
MODELING_RETENTION_LEASE_KEY = "platform:modeling-retention:leader"
MODELING_RETENTION_LEASE_TTL_S = 90_000  # 建模保留期清理租约秒数
# 报告调度单活租约键
REPORT_SCHEDULER_LEASE_KEY = "platform:report-scheduler:leader"
TIMESCALE_SCHEMA = "public"  # 时序扩展函数所在 schema
IDEMPOTENCY_NAMESPACE = "platform:dashboard"  # 幂等记录命名空间


@dataclass(frozen=True)
class DatasetParts:
    """台账模块的运行期依赖集合。"""

    dirty: DatasetDirtyLog  # 写入报脏口
    latest_cache: DatasetLatestCache  # 台账最新值缓存
    backfill: BackfillRunner  # 历史回填运行器
    recompute: RecomputeRunner  # 重算运行器
    lease: Lease  # 聚合采集单活租约
    retention_lease: Lease  # 保留期清理单活租约
    timezone: tzinfo  # 业务时区


@dataclass(frozen=True)
class Container:
    """平台服务进程内持有的运行期依赖容器。"""

    settings: Settings
    database: Database
    ac_source: ReadOnlySqlSource
    stream: RedisStream
    cache: Cache
    idempotency: IdempotencyStore
    module_catalog: ModuleCatalog
    points: PointCatalog
    history: HistorySource
    history_database: Database
    command_bus: CommandBus
    command_transport: RedisCommandTransport
    plan_notifier: PlanNotifier
    pubsub: PubSub
    snapshots: SnapshotSource
    viewers: SubscriptionViewers
    collect_watchers: SubscriptionWatchers
    viewer_database: Database
    realtime: RealtimeClient
    lease: Lease
    ac_publish_lease: Lease
    ac_daily_lease: Lease
    modeling_retention_lease: Lease
    nodes: OpcuaClient
    object_store: ObjectStore
    model_inference: InferencePool
    credential_cipher: CredentialCipher
    dataset: DatasetParts
    dataset_watchers: DatasetWatchers | None = None
    ai: AiClient | None = None
    report_scheduler_lease: Lease | None = None

    async def close(self) -> None:
        """关闭容器持有的全部运行期资源。"""
        await self.model_inference.close()
        await self.stream.close()
        await self.cache.close()
        await self.command_transport.close()
        await self.pubsub.close()
        await self.snapshots.close()
        await self.lease.close()
        await self.ac_publish_lease.close()
        await self.ac_daily_lease.close()
        await self.dataset.lease.close()
        await self.dataset.retention_lease.close()
        await self.modeling_retention_lease.close()
        if self.report_scheduler_lease is not None:
            await self.report_scheduler_lease.close()
        await self.realtime.close()
        await self.nodes.close()
        if self.ai is not None:
            await self.ai.close()
        await self.ac_source.dispose()
        await self.history_database.dispose()
        await self.viewer_database.dispose()
        await self.database.dispose()


def build_container(settings: Settings) -> Container:
    """按配置装配依赖容器。Args: settings。"""
    cache = Cache(url=settings.url(), timeout_s=settings.redis_timeout_s)
    database = _build_database(settings)
    history_database = _build_history_database(settings)
    viewer_database = _build_viewer_database(settings)
    pubsub = PubSub(url=settings.url(), timeout_s=settings.redis_timeout_s)
    transport = _build_command_transport(settings)
    return Container(
        settings=settings,
        database=database,
        ac_source=_build_ac_source(settings),
        stream=_build_stream(settings),
        cache=cache,
        idempotency=_build_idempotency(cache),
        module_catalog=load_module_catalog(),
        points=DatabasePointCatalog(sessions=database),
        history=ReadOnlyHistorySource(database=history_database),
        history_database=history_database,
        command_bus=_build_command_bus(settings, transport),
        command_transport=transport,
        plan_notifier=PlanNotifier(
            publisher=pubsub, channel=settings.collect_plan_channel
        ),
        pubsub=pubsub,
        snapshots=_build_snapshots(settings),
        viewers=SubscriptionViewers(source=_viewer_source(viewer_database)),
        collect_watchers=SubscriptionWatchers(
            source=_viewer_source(viewer_database)
        ),
        dataset_watchers=DatasetWatchers(
            source=_viewer_source(viewer_database)
        ),
        viewer_database=viewer_database,
        realtime=_build_realtime(settings),
        lease=_build_lease(settings, PUBLISHER_LEASE_KEY),
        ac_publish_lease=_build_lease(settings, AC_PUBLISH_LEASE_KEY),
        ac_daily_lease=_build_lease(settings, AC_DAILY_LEASE_KEY),
        modeling_retention_lease=_build_lease(
            settings, MODELING_RETENTION_LEASE_KEY
        ),
        nodes=_build_nodes(settings),
        object_store=create_object_store(settings),
        model_inference=InferencePool(),
        credential_cipher=_build_cipher(settings),
        ai=_ai_client(settings),
        dataset=_dataset(settings, database, history_database, cache),
        report_scheduler_lease=_build_lease(
            settings, REPORT_SCHEDULER_LEASE_KEY
        ),
    )


def _ai_client(settings: Settings) -> AiClient | None:
    """按配置创建 AI 服务客户端，未配置时返回空。Args: settings。"""
    if settings.ai_base_url is None:
        return None
    return AiClient(str(settings.ai_base_url), settings.edge_service_key)


def _dataset(
    settings: Settings,
    database: Database,
    history_database: Database,
    cache: Cache,
) -> DatasetParts:
    """装配台账模块依赖集合。

    Args: settings, database, history_database, cache。
    """
    latest_cache = DatasetLatestCache(store=cache)
    dirty = DatasetDirtyLog(sink=cache, invalidator=latest_cache)
    return DatasetParts(
        dirty=dirty,
        latest_cache=latest_cache,
        backfill=BackfillRunner(
            sessions=database,
            history=ReadOnlyHistorySource(database=history_database),
            dirty=dirty,
            jobs=BackfillJobs(store=cache),
            settings=settings,
        ),
        recompute=RecomputeRunner(
            sessions=database,
            dirty=dirty,
            jobs=BackfillJobs(
                store=cache, state_prefix=RECOMPUTE_STATE_PREFIX, label="重算"
            ),
            timezone=ZoneInfo(settings.dataset_bucket_timezone),
            instance=settings.app_instance,
        ),
        lease=_build_lease(settings, DATASET_LEASE_KEY),
        retention_lease=_build_lease(settings, DATASET_RETENTION_LEASE_KEY),
        timezone=ZoneInfo(settings.dataset_bucket_timezone),
    )


def _viewer_source(database: Database) -> ReadOnlyViewerSource:
    """创建订阅关系只读查询源。Args: database。"""
    return ReadOnlyViewerSource(database=database)


def _build_snapshots(settings: Settings) -> SnapshotSource:
    """创建实时快照只读数据源。Args: settings。"""
    return RedisSnapshotSource(
        url=settings.url(), timeout_s=settings.redis_timeout_s
    )


def _build_idempotency(cache: Cache) -> IdempotencyStore:
    """创建幂等结果存储。Args: cache。"""
    return IdempotencyStore(cache=cache, namespace=IDEMPOTENCY_NAMESPACE)


def _build_cipher(settings: Settings) -> CredentialCipher:
    """创建数据源凭据加解密器。Args: settings。"""
    return CredentialCipher(
        settings.collect_credential_secret.get_secret_value()
    )


def _build_nodes(settings: Settings) -> OpcuaClient:
    """创建 OPC UA 内部客户端。Args: settings。"""
    return OpcuaClient(
        base_url=settings.opcua_base_url,
        service_key=settings.edge_service_key.get_secret_value(),
        timeout_s=settings.opcua_timeout_s,
    )


def _build_realtime(settings: Settings) -> RealtimeClient:
    """创建实时推送中心内部客户端。Args: settings。"""
    return RealtimeClient(
        base_url=settings.realtime_base_url,
        service_key=settings.edge_service_key.get_secret_value(),
        timeout_s=settings.realtime_timeout_s,
    )


def _build_lease(settings: Settings, key: str) -> Lease:
    """按指定键名创建单活租约。Args: settings, key。"""
    return RedisLease(
        url=settings.url(),
        key=key,
        token=f"{settings.app_instance}:{uuid7()}",
        ttl_s=_ttl_of(settings, key),
        timeout_s=settings.redis_timeout_s,
    )


def _build_viewer_database(settings: Settings) -> Database:
    """创建订阅表只读连接池。Args: settings。"""
    return Database(
        dsn=settings.dsn(),
        profile=PoolProfile(
            pool_size=settings.publish_viewer_pool_size,
            max_overflow=0,
            connect_timeout_s=settings.postgres_connect_timeout_s,
            statement_timeout_ms=settings.postgres_statement_timeout_ms,
            lock_timeout_ms=settings.postgres_lock_timeout_ms,
        ),
        search_path=SUBSCRIPTION_SCHEMA,
    )


def _build_history_database(settings: Settings) -> Database:
    """创建归档宽表只读连接池。Args: settings。"""
    return Database(
        dsn=settings.dsn(),
        profile=PoolProfile(
            pool_size=settings.collect_history_pool_size,
            max_overflow=0,
            connect_timeout_s=settings.postgres_connect_timeout_s,
            statement_timeout_ms=settings.collect_history_statement_timeout_ms,
            lock_timeout_ms=settings.postgres_lock_timeout_ms,
        ),
        search_path=f"{HISTORY_SCHEMA},{TIMESCALE_SCHEMA}",
    )


def _build_command_transport(settings: Settings) -> RedisCommandTransport:
    """创建命令总线传输层。Args: settings。"""
    return RedisCommandTransport(
        url=settings.url(),
        block_s=max(
            settings.collect_browse_timeout_s,
            settings.collect_subtree_timeout_s,
        ),
    )


def _build_command_bus(
    settings: Settings, transport: RedisCommandTransport
) -> CommandBus:
    """创建命令总线客户端。Args: settings, transport。"""
    return CommandBus(
        transport=transport,
        browse_timeout_s=settings.collect_browse_timeout_s,
        command_timeout_s=settings.collect_command_timeout_s,
        subtree_timeout_s=settings.collect_subtree_timeout_s,
    )


def _build_database(settings: Settings) -> Database:
    """创建平台主库连接池。Args: settings。"""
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


def _build_ac_source(settings: Settings) -> ReadOnlySqlSource:
    """创建外部只读数据源。Args: settings。"""
    return ReadOnlySqlSource(
        dsn=settings.sqlserver_dsn(),
        profile=SourceProfile(
            pool_size=settings.sqlserver_pool_size,
            pool_recycle_s=settings.sqlserver_pool_recycle_s,
            login_timeout_s=settings.sqlserver_login_timeout_s,
            query_timeout_s=settings.sqlserver_query_timeout_s,
            charset=settings.sqlserver_charset,
        ),
    )


def _build_stream(settings: Settings) -> RedisStream:
    """创建平台作业流客户端。Args: settings。"""
    longest_block_ms = max(
        settings.acstartup_block_ms,
        settings.acmodel_block_ms,
        settings.modeling_block_ms,
        settings.acdaily_block_ms,
        COMPRESS_BLOCK_MS,
    )
    block_s = longest_block_ms / 1000
    return RedisStream(
        url=settings.url(),
        timeout_s=max(settings.redis_timeout_s, block_s + STREAM_READ_MARGIN_S),
        should_delete_on_ack=True,
    )


def _ttl_of(settings: Settings, key: str) -> int:
    """返回指定租约键对应的存活期秒数。Args: settings, key。"""
    if key == AC_PUBLISH_LEASE_KEY:
        return settings.acpublish_lease_ttl_s
    if key == AC_DAILY_LEASE_KEY:
        return settings.acdaily_lease_ttl_s
    if key == DATASET_LEASE_KEY:
        return settings.dataset_lease_ttl_s
    if key == DATASET_RETENTION_LEASE_KEY:
        return settings.dataset_retention_lease_ttl_s
    if key == MODELING_RETENTION_LEASE_KEY:
        return MODELING_RETENTION_LEASE_TTL_S
    return settings.publish_lease_ttl_s


async def tuned_worker(container: Container) -> Container:
    """读取建模与空调任务启动参数并更新容器配置。Args: container。"""
    async with container.database.session() as session:
        settings = await param_service.startup_settings(
            session, container.settings, ("modeling", "hvac")
        )
    return replace(container, settings=settings)
