"""装配平台服务运行时依赖的组合根。"""

from dataclasses import dataclass, replace
from datetime import tzinfo
from zoneinfo import ZoneInfo

from redis.asyncio import Redis

from lib.cache import Cache, PubSub
from lib.crypto import SecretCipher
from lib.db import (
    AsyncMilvusClient,
    AsyncTdengineClient,
    Database,
    PoolProfile,
    ReadOnlySqlSource,
    SourceProfile,
)
from lib.idempotency import IdempotencyStore
from lib.lifespan import AsyncAction
from lib.logging import get_logger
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
    DatabasePointCatalog,
    PlanNotifier,
    ReadOnlyHistorySource,
    RedisCommandTransport,
    RedisSnapshotSource,
    SnapshotSource,
    SubscriptionWatchers,
    TdengineHistorySource,
)
from platform_server.apps.dashboard.services import (
    SUBSCRIPTION_SCHEMA,
    ModuleCatalog,
    PointCatalog,
    ReadOnlyViewerSource,
    SubscriptionViewers,
    load_module_catalog,
)
from platform_server.apps.dataset.crud import TdengineRecordStore
from platform_server.apps.dataset.services import (
    RECOMPUTE_STATE_PREFIX,
    BackfillJobs,
    BackfillRunner,
    DatasetDirtyLog,
    DatasetLatestCache,
    RecomputeRunner,
)
from platform_server.apps.dataset.services.sessions import PairedSessions
from platform_server.apps.dataset.services.watchers import DatasetWatchers
from platform_server.apps.modeling.services.inference_pool import InferencePool
from platform_server.apps.runtime_params.services import param_service
from platform_server.lease import Lease, RedisLease, create_lease_redis
from platform_server.opcua import OpcuaClient
from platform_server.realtime import RealtimeClient
from platform_server.settings import (
    DB_SCHEMA,
    ROLE_PUBLISHER,
    ROLE_WORKER,
    Settings,
)
from timeseries import HISTORY_SCHEMA

_logger = get_logger("platform.container")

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
REPORT_SCHEDULER_LEASE_TTL_S = 180  # 报告调度租约秒数
TIMESCALE_SCHEMA = "public"  # 时序扩展函数所在 schema
IDEMPOTENCY_NAMESPACE = "platform:dashboard"  # 幂等记录命名空间


@dataclass(frozen=True)
class CloseStep:
    """单个容器资源的关停步骤与顺序分级。"""

    name: str
    action: AsyncAction
    order: int


@dataclass(frozen=True)
class DatasetParts:
    """台账模块的运行期依赖集合。"""

    dirty: DatasetDirtyLog  # 写入报脏口
    latest_cache: DatasetLatestCache  # 台账最新值缓存
    backfill: BackfillRunner  # 历史回填运行器
    recompute: RecomputeRunner  # 重算运行器
    timezone: tzinfo  # 业务时区


@dataclass(frozen=True)
class PublisherParts:
    """实时发布角色专用的订阅读取与单活租约集合。"""

    viewer_database: Database  # 订阅关系只读连接池
    viewers: SubscriptionViewers  # 大屏活跃订阅读取器
    collect_watchers: SubscriptionWatchers  # 采集活跃订阅读取器
    dataset_watchers: DatasetWatchers  # 台账活跃订阅读取器
    lease: Lease  # 发布单活租约


@dataclass(frozen=True)
class WorkerLeases:
    """后台任务角色专用的单活租约集合及共享连接。"""

    ac_publish: Lease  # 预测下发单活租约
    ac_daily: Lease  # 日增量调度单活租约
    dataset: Lease  # 台账聚合采集单活租约
    dataset_retention: Lease  # 台账保留期清理单活租约
    modeling_retention: Lease  # 建模保留期清理单活租约
    report_scheduler: Lease  # 报告调度单活租约
    redis: Redis | None = None  # 租约共享 Redis 客户端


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
    history_database: Database | None
    command_bus: CommandBus
    command_transport: RedisCommandTransport
    plan_notifier: PlanNotifier
    pubsub: PubSub
    snapshots: SnapshotSource
    realtime: RealtimeClient
    nodes: OpcuaClient
    object_store: ObjectStore
    model_inference: InferencePool
    credential_cipher: SecretCipher
    dataset: DatasetParts
    publisher_parts: PublisherParts | None = None
    worker_leases: WorkerLeases | None = None
    ai: AiClient | None = None
    state_database: Database | None = None
    timeseries_database: Database | None = None
    vector_database: Database | None = None
    vector_milvus_client: AsyncMilvusClient | None = None
    history_tdengine_client: AsyncTdengineClient | None = None
    timeseries_client: AsyncTdengineClient | None = None
    dataset_record_store: TdengineRecordStore | None = None

    @property
    def resolved_timeseries_database(self) -> Database:
        """返回台账时序记录使用的时序数据库连接池。"""
        return self.timeseries_database or self.database

    @property
    def resolved_vector_database(self) -> Database:
        """返回点位语义向量使用的向量数据库连接池。"""
        return self.vector_database or self.database

    def dataset_sessions(self) -> PairedSessions:
        """返回绑定了当前时序存储后端的台账配对会话工厂。"""
        return PairedSessions(
            self.database,
            self.resolved_timeseries_database,
            record_store=self.dataset_record_store,
        )

    def require_publisher_parts(self) -> PublisherParts:
        """返回实时发布角色专属依赖，未按该角色装配时报错。"""
        if self.publisher_parts is None:
            raise RuntimeError("当前容器未装配 publisher 角色依赖")
        return self.publisher_parts

    def require_worker_leases(self) -> WorkerLeases:
        """返回后台任务角色专属租约集合，未按该角色装配时报错。"""
        if self.worker_leases is None:
            raise RuntimeError("当前容器未装配 worker 角色租约")
        return self.worker_leases

    def close_steps(self) -> tuple[CloseStep, ...]:
        """返回按关停分级排列的容器资源释放步骤清单。"""
        steps: list[CloseStep] = [
            CloseStep("model_inference", self.model_inference.close, 96),
            CloseStep("stream", self.stream.close, 97),
            CloseStep("cache", self.cache.close, 97),
            CloseStep("command_bus", self.command_transport.close, 97),
            CloseStep("pubsub", self.pubsub.close, 97),
            CloseStep("snapshots", self.snapshots.close, 97),
            *self._lease_close_steps(),
            CloseStep("realtime", self.realtime.close, 97),
            CloseStep("opcua", self.nodes.close, 97),
        ]
        if self.ai is not None:
            steps.append(CloseStep("ai", self.ai.close, 97))
        steps.extend(self._pool_close_steps())
        return tuple(steps)

    def _lease_close_steps(self) -> tuple[CloseStep, ...]:
        """返回当前角色持有的单活租约与共享连接的关停步骤。"""
        steps: list[CloseStep] = []
        if self.publisher_parts is not None:
            steps.append(
                CloseStep("lease", self.publisher_parts.lease.close, 97)
            )
        if self.worker_leases is not None:
            leases = self.worker_leases
            for name, lease in (
                ("ac_publish_lease", leases.ac_publish),
                ("ac_daily_lease", leases.ac_daily),
                ("dataset_lease", leases.dataset),
                ("dataset_retention_lease", leases.dataset_retention),
                ("modeling_retention_lease", leases.modeling_retention),
                ("report_scheduler_lease", leases.report_scheduler),
            ):
                steps.append(CloseStep(name, lease.close, 97))
            if leases.redis is not None:
                steps.append(CloseStep("lease_redis", leases.redis.aclose, 97))
        return tuple(steps)

    def _pool_close_steps(self) -> tuple[CloseStep, ...]:
        """返回外部数据源与各数据库连接池的关停步骤。"""
        steps: list[CloseStep] = [
            CloseStep("ac_source", self.ac_source.dispose, 98),
        ]
        if self.history_database is not None:
            steps.append(
                CloseStep("history_database", self.history_database.dispose, 99)
            )
        if self.publisher_parts is not None:
            steps.append(
                CloseStep(
                    "viewer_database",
                    self.publisher_parts.viewer_database.dispose,
                    99,
                )
            )
        for name, client in (
            ("history_tdengine_client", self.history_tdengine_client),
            ("timeseries_client", self.timeseries_client),
            ("vector_milvus_client", self.vector_milvus_client),
        ):
            if client is not None:
                steps.append(CloseStep(name, client.dispose, 99))
        for name, db in (
            ("state_database", self.state_database),
            ("timeseries_database", self.timeseries_database),
            ("vector_database", self.vector_database),
        ):
            if db is not None and db is not self.database:
                steps.append(CloseStep(name, db.dispose, 99))
        steps.append(CloseStep("database", self.database.dispose, 99))
        return tuple(steps)

    async def close(self) -> None:
        """逐项隔离关闭容器持有的全部运行期资源，避免单点失败泄漏连接池。"""
        for step in sorted(self.close_steps(), key=lambda item: item.order):
            try:
                await step.action()
            except Exception as error:
                _logger.warning(
                    "container_resource_close_failed",
                    "关闭容器资源失败，继续释放其余资源",
                    resource=step.name,
                    error_type=type(error).__name__,
                )


@dataclass(frozen=True)
class _TimeSeriesParts:
    """聚合容器装配期的时序连接池、客户端与历史读侧实例。"""

    history: HistorySource
    history_database: Database | None = None
    timeseries_database: Database | None = None
    history_tdengine_client: AsyncTdengineClient | None = None
    timeseries_client: AsyncTdengineClient | None = None
    dataset_record_store: TdengineRecordStore | None = None


def _build_timeseries_parts(
    settings: Settings, database: Database
) -> _TimeSeriesParts:
    """按时序存储引擎装配历史只读源与台账记录读写后端。

    Args: settings, database。
    """
    if settings.timeseries_engine == "tdengine":
        history_client = _build_history_tdengine_client(settings)
        records_client = _build_timeseries_tdengine_client(settings)
        return _TimeSeriesParts(
            history=TdengineHistorySource(client=history_client),
            history_tdengine_client=history_client,
            timeseries_client=records_client,
            dataset_record_store=TdengineRecordStore(client=records_client),
        )
    history_database = _build_history_database(settings)
    return _TimeSeriesParts(
        history=ReadOnlyHistorySource(database=history_database),
        history_database=history_database,
        timeseries_database=_build_timeseries_database(settings, database),
    )


def build_container(settings: Settings) -> Container:
    """按配置与运行角色装配依赖容器。Args: settings。"""
    cache = Cache(url=settings.url(), timeout_s=settings.redis_timeout_s)
    database = _build_database(settings)
    state_database = _build_state_database(settings)
    vector_milvus_client = _build_vector_milvus_client(settings)
    vector_database = _build_vector_database(settings, database)
    ts_parts = _build_timeseries_parts(settings, database)
    paired = PairedSessions(
        database,
        ts_parts.timeseries_database or database,
        record_store=ts_parts.dataset_record_store,
    )
    pubsub = PubSub(url=settings.url(), timeout_s=settings.redis_timeout_s)
    transport = _build_command_transport(settings)
    publisher_parts = (
        _build_publisher_parts(settings)
        if settings.app_role == ROLE_PUBLISHER
        else None
    )
    worker_leases = (
        _build_worker_leases(settings)
        if settings.app_role == ROLE_WORKER
        else None
    )
    return Container(
        settings=settings,
        database=database,
        ac_source=_build_ac_source(settings),
        stream=_build_stream(settings),
        cache=cache,
        idempotency=_build_idempotency(cache),
        module_catalog=load_module_catalog(),
        points=DatabasePointCatalog(sessions=database),
        history=ts_parts.history,
        history_database=ts_parts.history_database,
        command_bus=_build_command_bus(settings, transport),
        command_transport=transport,
        plan_notifier=PlanNotifier(
            publisher=pubsub, channel=settings.collect_plan_channel
        ),
        pubsub=pubsub,
        snapshots=_build_snapshots(settings),
        realtime=_build_realtime(settings),
        nodes=_build_nodes(settings),
        object_store=create_object_store(settings),
        model_inference=InferencePool(),
        credential_cipher=_build_cipher(settings),
        dataset=_dataset(settings, paired, ts_parts.history, cache),
        publisher_parts=publisher_parts,
        worker_leases=worker_leases,
        ai=_ai_client(settings),
        state_database=state_database,
        timeseries_database=ts_parts.timeseries_database,
        vector_database=vector_database,
        vector_milvus_client=vector_milvus_client,
        history_tdengine_client=ts_parts.history_tdengine_client,
        timeseries_client=ts_parts.timeseries_client,
        dataset_record_store=ts_parts.dataset_record_store,
    )


def _build_publisher_parts(settings: Settings) -> PublisherParts:
    """按配置装配实时发布角色专属订阅读池与单活租约。Args: settings。"""
    viewer_database = _build_viewer_database(settings)
    return PublisherParts(
        viewer_database=viewer_database,
        viewers=SubscriptionViewers(source=_viewer_source(viewer_database)),
        collect_watchers=SubscriptionWatchers(
            source=_viewer_source(viewer_database)
        ),
        dataset_watchers=DatasetWatchers(
            source=_viewer_source(viewer_database)
        ),
        lease=_build_lease(
            settings,
            PUBLISHER_LEASE_KEY,
            ttl_s=settings.publish_lease_ttl_s,
        ),
    )


def _build_worker_leases(settings: Settings) -> WorkerLeases:
    """按配置装配后台任务角色共享连接的单活租约集合。Args: settings。"""
    lease_redis = create_lease_redis(
        settings.url(), timeout_s=settings.redis_timeout_s
    )
    return WorkerLeases(
        ac_publish=_build_lease(
            settings,
            AC_PUBLISH_LEASE_KEY,
            ttl_s=settings.acpublish_lease_ttl_s,
            client=lease_redis,
        ),
        ac_daily=_build_lease(
            settings,
            AC_DAILY_LEASE_KEY,
            ttl_s=settings.acdaily_lease_ttl_s,
            client=lease_redis,
        ),
        dataset=_build_lease(
            settings,
            DATASET_LEASE_KEY,
            ttl_s=settings.dataset_lease_ttl_s,
            client=lease_redis,
        ),
        dataset_retention=_build_lease(
            settings,
            DATASET_RETENTION_LEASE_KEY,
            ttl_s=settings.dataset_retention_lease_ttl_s,
            client=lease_redis,
        ),
        modeling_retention=_build_lease(
            settings,
            MODELING_RETENTION_LEASE_KEY,
            ttl_s=MODELING_RETENTION_LEASE_TTL_S,
            client=lease_redis,
        ),
        report_scheduler=_build_lease(
            settings,
            REPORT_SCHEDULER_LEASE_KEY,
            ttl_s=REPORT_SCHEDULER_LEASE_TTL_S,
            client=lease_redis,
        ),
        redis=lease_redis,
    )


def _ai_client(settings: Settings) -> AiClient | None:
    """按配置创建 AI 服务客户端，未配置时返回空。Args: settings。"""
    if settings.ai_base_url is None:
        return None
    return AiClient(str(settings.ai_base_url), settings.edge_service_key)


def _dataset(
    settings: Settings,
    paired: PairedSessions,
    history: HistorySource,
    cache: Cache,
) -> DatasetParts:
    """装配台账模块依赖集合。

    Args: settings, paired, history, cache。
    """
    latest_cache = DatasetLatestCache(store=cache)
    dirty = DatasetDirtyLog(sink=cache, invalidator=latest_cache)
    return DatasetParts(
        dirty=dirty,
        latest_cache=latest_cache,
        backfill=BackfillRunner(
            sessions=paired,
            history=history,
            dirty=dirty,
            jobs=BackfillJobs(store=cache),
            settings=settings,
        ),
        recompute=RecomputeRunner(
            sessions=paired,
            dirty=dirty,
            jobs=BackfillJobs(
                store=cache, state_prefix=RECOMPUTE_STATE_PREFIX, label="重算"
            ),
            timezone=ZoneInfo(settings.dataset_bucket_timezone),
            instance=settings.app_instance,
        ),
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


def _build_cipher(settings: Settings) -> SecretCipher:
    """创建数据源凭据加解密器。Args: settings。"""
    return SecretCipher(
        settings.collect_credential_secret.get_secret_value(),
        label="collect-credential",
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


def _build_lease(
    settings: Settings,
    key: str,
    *,
    ttl_s: int,
    client: Redis | None = None,
) -> Lease:
    """按指定键名与存活期创建单活租约。Args: settings, key, ttl_s, client。"""
    token = f"{settings.app_instance}:{uuid7()}"
    if client is not None:
        return RedisLease(
            client=client,
            key=key,
            token=token,
            ttl_s=ttl_s,
        )
    return RedisLease(
        url=settings.url(),
        key=key,
        token=token,
        ttl_s=ttl_s,
        timeout_s=settings.redis_timeout_s,
    )


def _build_viewer_database(settings: Settings) -> Database:
    """创建订阅表只读连接池。Args: settings。"""
    return Database(
        dsn=settings.dsn(),
        profile=PoolProfile(
            pool_size=settings.publish_viewer_pool_size,
            max_overflow=0,
            connect_timeout_s=settings.db_connect_timeout_s,
            statement_timeout_ms=settings.db_statement_timeout_ms,
            lock_timeout_ms=settings.db_lock_timeout_ms,
        ),
        search_path=SUBSCRIPTION_SCHEMA,
        schema_translate_map=settings.db_schema_translate_map(
            (SUBSCRIPTION_SCHEMA,)
        ),
    )


def _build_state_database(settings: Settings) -> Database | None:
    """按需创建采集运行态关系表只读连接池，单库 PG 复用历史只读源。

    Args: settings。
    """
    if (
        settings.db_engine == "postgresql"
        and not settings.has_dedicated_timeseries_db()
    ):
        return None
    return Database(
        dsn=settings.dsn(),
        profile=PoolProfile(
            pool_size=settings.publish_viewer_pool_size,
            max_overflow=0,
            connect_timeout_s=settings.db_connect_timeout_s,
            statement_timeout_ms=settings.db_statement_timeout_ms,
            lock_timeout_ms=settings.db_lock_timeout_ms,
        ),
        search_path=HISTORY_SCHEMA,
        schema_translate_map=settings.db_schema_translate_map(
            (HISTORY_SCHEMA,)
        ),
    )


def _build_history_database(settings: Settings) -> Database:
    """创建归档宽表只读时序连接池。Args: settings。"""
    return Database(
        dsn=settings.timeseries_dsn(),
        profile=settings.timeseries_pool_profile(
            pool_size=settings.collect_history_pool_size,
            statement_timeout_ms=settings.collect_history_statement_timeout_ms,
        ),
        search_path=f"{HISTORY_SCHEMA},{TIMESCALE_SCHEMA}",
    )


def _build_history_tdengine_client(settings: Settings) -> AsyncTdengineClient:
    """创建隔离的点位历史只读 TDengine 客户端连接池。Args: settings。"""
    return AsyncTdengineClient(
        dsn=settings.timeseries_dsn(),
        profile=settings.timeseries_pool_profile(
            pool_size=settings.collect_history_pool_size,
            statement_timeout_ms=settings.collect_history_statement_timeout_ms,
        ),
    )


def _build_timeseries_tdengine_client(
    settings: Settings,
) -> AsyncTdengineClient:
    """创建台账记录读写专用的 TDengine 客户端连接池。Args: settings。"""
    return AsyncTdengineClient(
        dsn=settings.timeseries_dsn(),
        profile=settings.timeseries_pool_profile(),
    )


def _build_timeseries_database(
    settings: Settings, relational: Database
) -> Database:
    """创建台账时序记录读写连接池，同库部署时复用关系主库。

    Args: settings, relational。
    """
    if not settings.has_dedicated_timeseries_db():
        return relational
    return Database(
        dsn=settings.timeseries_dsn(),
        profile=settings.timeseries_pool_profile(),
        search_path=f"{settings.timeseries_schema},{TIMESCALE_SCHEMA}",
    )


def _build_vector_milvus_client(
    settings: Settings,
) -> AsyncMilvusClient | None:
    """按配置创建点位语义索引使用的异步 Milvus 客户端，非 Milvus 模式返回空。

    Args: settings。
    """
    if (
        settings.vector_engine != "milvus"
        or not settings.has_dedicated_vector_db()
    ):
        return None
    return AsyncMilvusClient(
        dsn=settings.vector_dsn(),
        profile=settings.vector_pool_profile(),
        search_consistency_level=settings.vector_search_consistency,
    )


def _build_vector_database(
    settings: Settings, relational: Database
) -> Database | None:
    """创建点位语义向量读写连接池，同库复用主库、Milvus 或无 AI 非 PG 返回空。

    Args: settings, relational。
    """
    if settings.vector_engine == "milvus":
        return None
    if not settings.has_dedicated_vector_db():
        return relational if settings.db_engine == "postgresql" else None
    return Database(
        dsn=settings.vector_dsn(),
        profile=settings.vector_pool_profile(),
        search_path=settings.vector_schema,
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
        profile=settings.db_pool_profile(),
        search_path=settings.db_schema,
        schema_translate_map=settings.db_schema_translate_map(
            (DB_SCHEMA, SUBSCRIPTION_SCHEMA, HISTORY_SCHEMA)
        ),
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


async def tuned_worker(container: Container) -> Container:
    """读取建模与空调任务启动参数并更新容器配置。Args: container。"""
    async with container.database.session() as session:
        settings = await param_service.startup_settings(
            session, container.settings, ("modeling", "hvac")
        )
    return replace(container, settings=settings)
