"""装配本服务的协作对象依赖容器。"""

from dataclasses import dataclass

from lib.auth import PasswordHasher
from lib.cache import Cache
from lib.db import Database, PoolProfile
from lib.idempotency import IdempotencyStore
from opcua_server.apps.instance.runtime.pki import PkiStore
from opcua_server.apps.instance.runtime.ports import PortAllocator
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.runtime.valuewatch import OnValueChange
from opcua_server.apps.instance.services import (
    InstanceService,
    NodeBatchService,
    NodeService,
    RealtimeClient,
    SecurityService,
    TopicReconciler,
    ValuePublisher,
)
from opcua_server.apps.instance.services.identity_directory import (
    InstanceIdentityDirectory,
)
from opcua_server.settings import Settings

IDEMPOTENCY_NAMESPACE = "opcua"  # 幂等记录命名空间


@dataclass(frozen=True)
class Container:
    """进程内长生命周期依赖对象容器。"""

    settings: Settings
    database: Database
    cache: Cache
    supervisor: InstanceSupervisor
    instances: InstanceService
    nodes: NodeService
    node_batch: NodeBatchService
    security: SecurityService
    idempotency: IdempotencyStore
    realtime: RealtimeClient
    values: ValuePublisher
    reconciler: TopicReconciler


def _build_database(settings: Settings) -> Database:
    """按配置构建数据库连接池对象。

    Args: settings。
    """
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


def _build_supervisor(
    settings: Settings,
    identities: InstanceIdentityDirectory,
    on_value_change: OnValueChange | None = None,
) -> InstanceSupervisor:
    """按配置构建实例监督器。

    Args: settings, identities, on_value_change。
    """
    return InstanceSupervisor(
        on_value_change=on_value_change,
        identity_directory=identities,
        ports=PortAllocator(settings.ports()),
        pki=PkiStore(
            settings.pki_dir,
            valid_days=settings.cert_valid_days,
            advertised_host=settings.advertised_host,
        ),
        max_instances=settings.max_instances,
    )


def build_container(settings: Settings) -> Container:
    """按配置装配服务依赖容器。

    Args: settings。
    """
    database = _build_database(settings)
    cache = Cache(url=settings.url(), timeout_s=settings.redis_timeout_s)
    realtime = RealtimeClient(
        base_url=settings.realtime_base_url,
        service_key=settings.edge_service_key.get_secret_value(),
        timeout_s=settings.realtime_timeout_s,
    )
    values = ValuePublisher(
        realtime=realtime,
        window_ms=settings.publish_window_ms,
        max_items=settings.publish_max_nodes,
    )
    identities = InstanceIdentityDirectory(database, PasswordHasher())
    supervisor = _build_supervisor(settings, identities, values.record)
    return Container(
        settings=settings,
        database=database,
        cache=cache,
        supervisor=supervisor,
        instances=InstanceService(
            database=database,
            supervisor=supervisor,
            advertised_host=settings.advertised_host,
            realtime=realtime,
        ),
        nodes=NodeService(database=database, supervisor=supervisor),
        node_batch=NodeBatchService(database=database, supervisor=supervisor),
        security=SecurityService(
            database=database,
            supervisor=supervisor,
            identities=identities,
        ),
        idempotency=IdempotencyStore.for_database_writes(
            cache, IDEMPOTENCY_NAMESPACE
        ),
        realtime=realtime,
        values=values,
        reconciler=TopicReconciler(database=database, realtime=realtime),
    )
