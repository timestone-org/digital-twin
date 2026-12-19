"""组合根：把配置拧成各个协作对象。装配只在这里发生，模块顶层不做副作用。"""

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
    RecomputeRunner,
)
from platform_server.apps.modeling.services.inference_pool import InferencePool
from platform_server.apps.runtime_params.services import param_service
from platform_server.lease import Lease, RedisLease
from platform_server.opcua import OpcuaClient
from platform_server.realtime import RealtimeClient
from platform_server.settings import Settings
from timeseries import HISTORY_SCHEMA

# 阻塞读之外留给服务端应答与网络的余量
STREAM_READ_MARGIN_S = 2.0

# 单活租约的键。⚠ 全系统只有一个大屏发布者，键名写死而不是配置项：让它可配
# 等于让两份配置各选出一个主，而两个主会对同一个主题各推各的
PUBLISHER_LEASE_KEY = "platform:publisher:leader"
# 预测下发与每日增量各自的单活租约键。理由同上：写死不可配
AC_PUBLISH_LEASE_KEY = "platform:ac-publish:leader"
AC_DAILY_LEASE_KEY = "platform:ac-startup-daily:leader"
DATASET_LEASE_KEY = "platform:dataset-collect:leader"
# 台账保留期清理的租约。⚠ 与采集那把分开：共用一把会让「今晚采不采」顺带
# 决定「今晚清不清」，而两条循环的节奏差着三个量级（一分钟 vs 一天）
DATASET_RETENTION_LEASE_KEY = "platform:dataset-retention:leader"
# 建模保留期清理的单活租约键与存活期（长于 86400s 清理周期），避免多副本并发抢删
MODELING_RETENTION_LEASE_KEY = "platform:modeling-retention:leader"
MODELING_RETENTION_LEASE_TTL_S = 90_000
REPORT_SCHEDULER_LEASE_KEY = "platform:report-scheduler:leader"

# timescaledb 扩展所在的 schema。⚠ 它必须跟在归档只读池的 search_path 里：
# `time_bucket` / `last` / `first` 都是扩展装出来的函数，只把 search_path 指向
# 归档 schema 时它们**一个都解析不到**，报的是「function time_bucket(...) does
# not exist」——一句看起来像版本不对、其实是路径不对的错。
# ⚠ 表名仍然写完全限定：这一段只为函数解析，不为表。
TIMESCALE_SCHEMA = "public"

# 幂等记录的键前缀。⚠ **不许随手改**：它是已经在 Redis 里的键，改了等于把一批
# 还在有效期内（24h）的幂等记录一次作废，而作废的后果是客户端的一次重试真的
# 又执行了一遍——建两个大屏、或者向 PLC 写两次
IDEMPOTENCY_NAMESPACE = "platform:dashboard"


@dataclass(frozen=True)
class DatasetParts:
    """台账那一面的长生命周期件，五件收成一包。

    ⚠ 收成一件而不是在 `Container` 上平铺五个字段：它们的装配依赖完全一致
    （都只要 settings / 连接池 / cache），而每加一期就往装配那一段再多两行
    ——那一段贴着 50 行的上限，第 7 期（保留期清理）会当场把它顶破。
    ⚠ 收拢**不许**换成 `**dict[str, Any]` 那种展开：那样 pyright 对这一整段
    的关键字参数一个都检查不到，拼错一个字段名要到运行期才炸。
    """

    #: 写入后的报脏口，见 docs/DATASET_DESIGN.md §16
    dirty: DatasetDirtyLog
    #: 历史回填的起跑口，兼在跑的那几个后台任务的强引用（§14）
    backfill: BackfillRunner
    #: 重算任务的起跑口（§14.10）。⚠ 锁与回填共用一把
    recompute: RecomputeRunner
    #: 聚合采集器的单活租约（§13.4）
    lease: Lease
    #: 保留期清理的单活租约（§15.4）。⚠ 与上面那把分开，理由见键名旁的告诫
    retention_lease: Lease
    #: 按日历回推月/年窗口时用的业务时区。⚠ 在装配时解析而不是用到再解析：
    #: 时区名写错了要在进程启动时就拒绝，而不是等某一条公式算到月窗口才 500
    timezone: tzinfo


@dataclass(frozen=True)
class Container:
    """一个进程内的全部长生命周期对象。"""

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
    # 采集配置页的活跃集合。⚠ 与 `viewers` 读的是同一张订阅表、同一个只读连接
    # 池，只是把主题解释成了另一种实体——两条链路各自解释自己的主题前缀
    collect_watchers: SubscriptionWatchers
    viewer_database: Database
    realtime: RealtimeClient
    lease: Lease
    # ⚠ 六把租约互不相干：大屏发布、预测下发、每日增量、台账采集、台账清理、
    # 建模清理各自单活（台账两把在 `dataset` 上），互不牵连
    ac_publish_lease: Lease
    ac_daily_lease: Lease
    modeling_retention_lease: Lease
    nodes: OpcuaClient
    object_store: ObjectStore
    # 开放推理进程与已核验模型的工作进程缓存
    model_inference: InferencePool
    # 数据源口令的加解密器。密钥派生只在装配时做一次
    credential_cipher: CredentialCipher
    dataset: DatasetParts
    ai: AiClient | None = None
    report_scheduler_lease: Lease | None = None

    async def close(self) -> None:
        """按安全顺序关闭容器持有的全部长生命周期资源，连接池最后关闭。"""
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
    """按配置装配容器。

    Args: settings。
    """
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
        # 绑点的存在性由采集配置面的点位表回答：绑一个不存在的点位当场 400
        # 并指到字段，而不是静默放行一条永不产数据的绑定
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
        viewer_database=viewer_database,
        realtime=_build_realtime(settings),
        lease=_build_lease(settings, PUBLISHER_LEASE_KEY),
        ac_publish_lease=_build_lease(settings, AC_PUBLISH_LEASE_KEY),
        ac_daily_lease=_build_lease(settings, AC_DAILY_LEASE_KEY),
        modeling_retention_lease=_build_lease(
            settings, MODELING_RETENTION_LEASE_KEY
        ),
        nodes=_build_nodes(settings),
        # ⚠ 构造不连网：桶不存在要到第一次真正读写时才报，不在启动期误判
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
    """无 AI 形态不建立连接。Args: settings。"""
    if settings.ai_base_url is None:
        return None
    return AiClient(str(settings.ai_base_url), settings.edge_service_key)


def _dataset(
    settings: Settings,
    database: Database,
    history_database: Database,
    cache: Cache,
) -> DatasetParts:
    """台账那一面的五件。⚠ 构造不起任务、不连网：回填只在有人 POST 时才跑。

    ⚠ 回填取数走归档那**一个**只读连接池（与采集读侧同一个）：一次跨月的时序
    扫描不该把业务写连接连同它持有的锁一起占住，而另建一个池等于多出一个没有
    任何一处会去关的连接池。
    Args: settings, database, history_database, cache。
    """
    return DatasetParts(
        dirty=DatasetDirtyLog(sink=cache),
        backfill=BackfillRunner(
            sessions=database,
            history=ReadOnlyHistorySource(database=history_database),
            dirty=DatasetDirtyLog(sink=cache),
            jobs=BackfillJobs(store=cache),
            settings=settings,
        ),
        recompute=RecomputeRunner(
            sessions=database,
            dirty=DatasetDirtyLog(sink=cache),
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
    """订阅表的只读面。

    ⚠ 两条链路各建一个：它们读的是同一张表、同一个只读连接池，只是把主题
    解释成了另一种实体。
    Args: database。
    """
    return ReadOnlyViewerSource(database=database)


def _build_snapshots(settings: Settings) -> SnapshotSource:
    """实时快照的只读面。发布器角色才用，但每个角色装的是同一份容器。

    Args: settings。
    """
    return RedisSnapshotSource(
        url=settings.url(), timeout_s=settings.redis_timeout_s
    )


def _build_idempotency(cache: Cache) -> IdempotencyStore:
    """幂等结果的缓存面。命名空间见 `IDEMPOTENCY_NAMESPACE` 的告诫。

    Args: cache。
    """
    return IdempotencyStore(cache=cache, namespace=IDEMPOTENCY_NAMESPACE)


def _build_cipher(settings: Settings) -> CredentialCipher:
    """数据源口令的加解密器。密钥派生只在装配时做一次。

    Args: settings。
    """
    return CredentialCipher(
        settings.collect_credential_secret.get_secret_value()
    )


def _build_nodes(settings: Settings) -> OpcuaClient:
    """打 opcua-server 内部端点的客户端。⚠ 构造不连网。

    Args: settings。
    """
    return OpcuaClient(
        base_url=settings.opcua_base_url,
        service_key=settings.edge_service_key.get_secret_value(),
        timeout_s=settings.opcua_timeout_s,
    )


def _build_realtime(settings: Settings) -> RealtimeClient:
    """打 realtime-hub 内部端点的客户端。⚠ 构造不连网。

    Args: settings。
    """
    return RealtimeClient(
        base_url=settings.realtime_base_url,
        service_key=settings.edge_service_key.get_secret_value(),
        timeout_s=settings.realtime_timeout_s,
    )


def _build_lease(settings: Settings, key: str) -> Lease:
    """一把单活租约。⚠ 构造不连网。

    Args: settings, key。
    """
    return RedisLease(
        url=settings.url(),
        key=key,
        # ⚠ 令牌必须每个进程唯一：两个副本同名就会互相续到对方的租约上。
        # 主机名不够——同一台机器上的两个进程主机名相同
        token=f"{settings.app_instance}:{uuid7()}",
        ttl_s=_ttl_of(settings, key),
        timeout_s=settings.redis_timeout_s,
    )


def _build_viewer_database(settings: Settings) -> Database:
    """hub 那张订阅表的只读连接池。

    ⚠ 独立一池且很小：发布循环每一拍问一次「谁在看」，而它问的是别人的
    schema（`realtime` 归 realtime-hub 写独占，ADR-0003）。
    ⚠ search_path 指向对方的 schema，但查询仍写完全限定的表名——配错时要的是
    「表不存在」，不是静默命中本服务 schema 里某张同名表。
    Args: settings。
    """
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
    """归档宽表的只读连接池。

    ⚠ 独立一池：一次跨月的时序扫描不该把业务写连接连同它持有的锁一起占住。
    ⚠ search_path 指向归档 schema，但查询仍然写完全限定的表名——配错时要的是
    「表不存在」，不是静默命中本服务 schema 里某张同名表。
    ⚠ 后面还要跟上 `TIMESCALE_SCHEMA`，理由见那个常量。
    Args: settings。
    """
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
    """命令总线的传输面。⚠ 构造不连网。

    ⚠ `block_s` 取**最长**的那一档预算，不是浏览那一档：socket 超时是按它算
    出来的，比实际阻塞时长短就会在等应答等满一拍时被驱动层判成读超时——于是
    「现场还没答复」被报成「Redis 坏了」。
    Args: settings。
    """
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
    """命令总线的业务面。每个动作各有预算，且都不重试。

    Args: settings, transport。
    """
    return CommandBus(
        transport=transport,
        browse_timeout_s=settings.collect_browse_timeout_s,
        command_timeout_s=settings.collect_command_timeout_s,
        subtree_timeout_s=settings.collect_subtree_timeout_s,
    )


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


def _build_ac_source(settings: Settings) -> ReadOnlySqlSource:
    """外部只读数据源。⚠ 只跑 SELECT，不建表、不迁移，见 docs/adr/0006。

    Args: settings。
    """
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
    """装配平台作业流。各流由独占消费组处理，结果另行持久化。

    ⚠ 套接字超时必须**大于**阻塞读的时长，否则队列一空就必然超时：服务端正
    按约定挂起 `block_ms`，客户端却在 `redis_timeout_s` 就先放弃，于是空队列
    被报成故障。`redis_timeout_s` 是给一问一答的调用用的，不管阻塞读。各条消费
    循环共用这一个客户端，故取其中最长的阻塞时长。
    Args: settings。
    """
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
    """这把租约的存活期。

    ⚠ 五条循环的节奏差着好几个量级（大屏一秒一拍、下发与台账采集一分钟一拍、
    增量与台账清理一天一次），共用一个 TTL 会让慢的那条在两拍之间就把租约丢了。
    ⚠ 清理那把必须**大于清理周期的上限**（运行参数目录钉的 24 小时）：续期只
    发生在每一趟醒来时，TTL 比周期还短就是每一趟都先把租约丢了。

    Args: settings, key。
    """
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
    """读取建模和空调任务在启动时使用的覆盖值。"""
    async with container.database.session() as session:
        settings = await param_service.startup_settings(
            session, container.settings, ("modeling", "hvac")
        )
    return replace(container, settings=settings)
