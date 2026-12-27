"""服务依赖装配容器。"""

import socket
from dataclasses import dataclass

from lib.auth import JwtCodec
from lib.cache import Cache, PubSub
from lib.db import Database
from realtime_hub.apps.channel.crud import (
    PublicGrantCrud,
    SubscriptionCrud,
    TopicCrud,
)
from realtime_hub.apps.channel.services import (
    AnonymousQuota,
    AuthClient,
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
)
from realtime_hub.settings import DB_SCHEMA, Settings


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
    auth_client: AuthClient
    replica: str


def _build_database(settings: Settings) -> Database:
    """按配置构造数据库连接管理器。

    Args: settings。
    """
    return Database(
        dsn=settings.dsn(),
        profile=settings.db_pool_profile(),
        search_path=settings.db_schema,
        schema_translate_map=settings.db_schema_translate_map((DB_SCHEMA,)),
    )


def build_container(settings: Settings) -> Container:
    """按配置装配服务容器。

    Args: settings。
    """
    database = _build_database(settings)
    replica = settings.app_instance.strip() or socket.gethostname()
    topics = TopicCrud()
    journal = SubscriptionJournal(
        database=database,
        crud=SubscriptionCrud(),
        replica=replica,
    )
    connections = ConnectionRegistry()
    auth_client = AuthClient(
        base_url=settings.auth_base_url,
        service_key=settings.edge_service_key.get_secret_value(),
        timeout_s=settings.auth_timeout_s,
    )
    pubsub = PubSub(url=settings.url(), timeout_s=settings.redis_timeout_s)
    registry = TopicRegistry(
        database=database,
        catalog=auth_client,
        topics=topics,
        connections=connections,
        pubsub=pubsub,
        fanout_channel=settings.fanout_channel,
    )
    grants = PublicGrantRegistry(database=database, grants=PublicGrantCrud())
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
        registry=registry,
        grants=grants,
        sweeper=PublicConnectionSweeper(
            connections=connections,
            grants=grants,
            interval_s=settings.public_recheck_interval_s,
        ),
        publisher=PublishService(
            database=database,
            pubsub=pubsub,
            topics=topics,
            channel=settings.fanout_channel,
            max_items=settings.max_payload_items,
        ),
        session=SessionService(
            _session_deps(
                settings,
                auth_client=auth_client,
                registry=registry,
                connections=connections,
                journal=journal,
                grants=grants,
            )
        ),
        journal=journal,
        auth_client=auth_client,
        replica=replica,
    )


def _session_deps(
    settings: Settings,
    *,
    auth_client: AuthClient,
    registry: TopicRegistry,
    connections: ConnectionRegistry,
    journal: SubscriptionJournal,
    grants: PublicGrantRegistry,
) -> SessionDeps:
    """构造会话服务所需的依赖集合。

    Args: settings, auth_client, registry, connections, journal, grants。
    """
    return SessionDeps(
        codec=JwtCodec(
            signing_key=settings.jwt_secret.get_secret_value(),
            verification_keys=settings.verification_keys(),
            issuer=settings.jwt_issuer,
        ),
        codes=auth_client,
        registry=registry,
        connections=connections,
        journal=journal,
        public=PublicAccess(
            grants=grants,
            quota=AnonymousQuota(
                max_total=settings.public_max_connections,
                max_per_ticket=settings.public_max_connections_per_ticket,
            ),
            ttl_s=settings.public_grant_ttl_s,
        ),
    )
