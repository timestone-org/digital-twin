"""服务依赖装配容器。"""

import socket
from dataclasses import dataclass

from lib.auth import JwtCodec
from lib.cache import Cache, PubSub
from lib.db import Database, PoolProfile
from realtime_hub.apps.channel.crud import (
    PublicGrantCrud,
    SubscriptionCrud,
    TopicCrud,
)
from realtime_hub.apps.channel.services import (
    AnonymousQuota,
    CodeCatalog,
    ConnectionRegistry,
    FanoutListener,
    PublicAccess,
    PublicConnectionSweeper,
    PublicGrantRegistry,
    PublishService,
    SessionDeps,
    SessionService,
    SubscriptionJournal,
    TopicRegistry,
    UserCodeSource,
)
from realtime_hub.settings import Settings


@dataclass(frozen=True)
class Container:
    """保存进程级长生命周期协作对象。"""

    settings: Settings
    database: Database
    cache: Cache
    pubsub: PubSub
    connections: ConnectionRegistry
    fanout: FanoutListener
    registry: TopicRegistry
    grants: PublicGrantRegistry
    sweeper: PublicConnectionSweeper
    publisher: PublishService
    session: SessionService
    journal: SubscriptionJournal
    user_codes: UserCodeSource
    code_catalog: CodeCatalog
    replica: str


def _build_database(settings: Settings) -> Database:
    """按配置构造数据库连接管理器。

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


def build_container(settings: Settings) -> Container:
    """按配置装配服务容器。

    Args: settings。
    """
    database = _build_database(settings)
    topics = TopicCrud()
    journal = SubscriptionJournal(
        database=database,
        crud=SubscriptionCrud(),
        replica=socket.gethostname(),
    )
    connections = ConnectionRegistry()
    catalog = CodeCatalog(
        base_url=settings.auth_base_url,
        service_key=settings.edge_service_key.get_secret_value(),
        timeout_s=settings.auth_timeout_s,
    )
    pubsub = PubSub(url=settings.url(), timeout_s=settings.redis_timeout_s)
    registry = TopicRegistry(
        database=database,
        catalog=catalog,
        topics=topics,
        connections=connections,
        pubsub=pubsub,
        fanout_channel=settings.fanout_channel,
    )
    parts = _Parts(
        database=database,
        topics=topics,
        journal=journal,
        connections=connections,
        registry=registry,
        grants=PublicGrantRegistry(
            database=database, grants=PublicGrantCrud(), topics=topics
        ),
        pubsub=pubsub,
        user_codes=UserCodeSource(
            base_url=settings.auth_base_url,
            service_key=settings.edge_service_key.get_secret_value(),
            timeout_s=settings.auth_timeout_s,
        ),
        code_catalog=catalog,
    )
    return _assemble(settings, parts)


@dataclass(frozen=True)
class _Parts:
    """暂存容器装配过程中的协作对象。"""

    database: Database
    topics: TopicCrud
    journal: SubscriptionJournal
    connections: ConnectionRegistry
    registry: TopicRegistry
    grants: PublicGrantRegistry
    pubsub: PubSub
    user_codes: UserCodeSource
    code_catalog: CodeCatalog


def _assemble(settings: Settings, parts: _Parts) -> Container:
    """将协作对象组装为服务容器。

    Args: settings, parts。
    """
    database = parts.database
    pubsub = parts.pubsub
    connections = parts.connections
    return Container(
        settings=settings,
        database=database,
        cache=Cache(url=settings.url(), timeout_s=settings.redis_timeout_s),
        pubsub=pubsub,
        connections=connections,
        fanout=FanoutListener(
            pubsub=pubsub,
            connections=connections,
            channel=settings.fanout_channel,
        ),
        registry=parts.registry,
        grants=parts.grants,
        sweeper=PublicConnectionSweeper(
            connections=connections,
            grants=parts.grants,
            interval_s=settings.public_recheck_interval_s,
        ),
        publisher=PublishService(
            database=database,
            pubsub=pubsub,
            topics=parts.topics,
            channel=settings.fanout_channel,
            max_items=settings.max_payload_items,
        ),
        session=SessionService(_session_deps(settings, parts)),
        journal=parts.journal,
        user_codes=parts.user_codes,
        code_catalog=parts.code_catalog,
        replica=socket.gethostname(),
    )


def _session_deps(settings: Settings, parts: _Parts) -> SessionDeps:
    """构造会话服务所需的依赖集合。

    Args: settings, parts。
    """
    return SessionDeps(
        codec=JwtCodec(
            signing_key=settings.jwt_secret.get_secret_value(),
            verification_keys=settings.verification_keys(),
            issuer=settings.jwt_issuer,
        ),
        codes=parts.user_codes,
        registry=parts.registry,
        connections=parts.connections,
        journal=parts.journal,
        public=PublicAccess(
            grants=parts.grants,
            quota=AnonymousQuota(
                max_total=settings.public_max_connections,
                max_per_ticket=settings.public_max_connections_per_ticket,
            ),
            ttl_s=settings.public_grant_ttl_s,
        ),
    )
