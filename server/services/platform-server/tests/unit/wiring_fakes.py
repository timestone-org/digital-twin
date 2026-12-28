"""非 HTTP 角色（worker / publisher）共用的装配测试替身。"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import cast
from unittest.mock import MagicMock

from pydantic import SecretStr
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from lib.cache import Cache, PubSub
from lib.cache.protocol import CacheLike
from lib.crypto import SecretCipher
from lib.db import Database, ReadOnlySqlSource
from lib.idempotency import IdempotencyStore
from lib.stream import RedisStream
from lib.testing import FakeObjectStore, InMemoryCache
from platform_server.apps.collect.services import (
    CommandBus,
    PlanNotifier,
    SubscriptionWatchers,
)
from platform_server.apps.collect.services.command_transport import (
    RedisCommandTransport,
)
from platform_server.apps.dashboard.services import (
    StaticPointCatalog,
    SubscriptionViewers,
    load_module_catalog,
)
from platform_server.apps.dataset.services.watchers import DatasetWatchers
from platform_server.apps.modeling.services.inference_pool import InferencePool
from platform_server.container import (
    IDEMPOTENCY_NAMESPACE,
    Container,
    PublisherParts,
    WorkerLeases,
)
from platform_server.lease import Lease
from platform_server.opcua import OpcuaClient
from platform_server.realtime import RealtimeClient
from platform_server.settings import ROLE_PUBLISHER, ROLE_WORKER, Settings
from unit.collect_fakes import (
    FakeChannelPublisher,
    FakeCommandTransport,
    FakeHistorySource,
)
from unit.dataset_fakes import dataset_parts
from unit.opcua_fakes import FakeNodeWriter
from unit.publish_fakes import FakeSnapshotSource, FakeViewerSource

PLACEHOLDER = "wiring-test"  # 装配配置占位值
PLAN_CHANNEL = "collect:plan:changed"  # 计划变更订阅频道名


@dataclass
class FakeDependency:
    """只回答通不通，并把自己被关的次序记进共享的账本。"""

    name: str
    ledger: list[str]
    is_reachable: bool = True

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """启动装配测试的运行参数表为空。"""
        session = MagicMock(spec=AsyncSession)
        result = MagicMock()
        result.scalars.return_value.all.return_value = []
        session.execute.return_value = result
        session.scalars.return_value = result.scalars.return_value
        session.scalar.return_value = None
        yield session

    async def ping(self) -> bool:
        """返回预设可达状态。"""
        return self.is_reachable

    async def dispose(self) -> None:
        """记录依赖销毁步骤。"""
        self.ledger.append(self.name)

    async def close(self) -> None:
        """记录依赖关闭步骤。"""
        self.ledger.append(self.name)

    async def aclose(self) -> None:
        """记录异步客户端关闭步骤。"""
        self.ledger.append(self.name)


@dataclass
class LedgerSnapshotSource(FakeSnapshotSource):
    """快照面，关掉时记一笔账。"""

    name: str = "snapshots"
    ledger: list[str] = field(default_factory=list[str])

    async def close(self) -> None:
        """记录快照源关闭步骤。"""
        self.ledger.append(self.name)


@dataclass
class LedgerLease:
    """租约，让位与关闭都记账。语义照 `RedisLease`。"""

    ledger: list[str]
    is_grantable: bool = True
    is_renewable: bool = True

    async def acquire(self) -> bool:
        """返回预设租约获取结果。"""
        return self.is_grantable

    async def renew(self) -> bool:
        """返回预设租约续期结果。"""
        return self.is_renewable

    async def release(self) -> None:
        """记录租约让位步骤。"""
        self.ledger.append("lease_released")

    async def close(self) -> None:
        """记录租约关闭步骤。"""
        self.ledger.append("lease")


def build_settings(
    *, role: str = ROLE_WORKER, instance: str = "worker-1"
) -> Settings:
    """一份能构造出来的非 HTTP 角色配置，不连任何依赖。

    Args: role, instance。
    """
    return Settings(
        _env_file=None,
        app_role=role,
        app_instance=instance,
        postgres_host=PLACEHOLDER,
        postgres_user=PLACEHOLDER,
        postgres_password=SecretStr(PLACEHOLDER),
        postgres_db=PLACEHOLDER,
        sqlserver_host=PLACEHOLDER,
        sqlserver_user=PLACEHOLDER,
        sqlserver_password=SecretStr(PLACEHOLDER),
        sqlserver_database=PLACEHOLDER,
        redis_host=PLACEHOLDER,
        edge_signing_secret=SecretStr("x" * 32),
        edge_service_key=SecretStr("y" * 32),
        collect_credential_secret=SecretStr("c" * 32),
        objectstore_endpoint="http://placeholder:9000",
        objectstore_bucket=PLACEHOLDER,
        objectstore_access_key=SecretStr(PLACEHOLDER),
        objectstore_secret_key=SecretStr("z" * 12),
    )


def _command_bus() -> CommandBus:
    """一条打假件的命令总线。三档预算在用例里固定住。"""
    return CommandBus(
        transport=FakeCommandTransport(),
        browse_timeout_s=10.0,
        command_timeout_s=5.0,
        subtree_timeout_s=15.0,
    )


def _realtime() -> RealtimeClient:
    """一个指向假地址的实时客户端。用例不许真发请求。"""
    return RealtimeClient(
        base_url="http://realtime-test",
        service_key=PLACEHOLDER,
        timeout_s=1.0,
    )


def _idempotency(cache: CacheLike) -> IdempotencyStore:
    """幂等结果的缓存面，命名空间与生产装配一致。

    Args: cache。
    """
    return IdempotencyStore(cache=cache, namespace=IDEMPOTENCY_NAMESPACE)


def _publisher_parts(ledger: list[str]) -> PublisherParts:
    """构造实时发布角色专用的替身依赖集合。Args: ledger。"""
    return PublisherParts(
        viewer_database=cast(
            Database, FakeDependency("viewer_database", ledger)
        ),
        viewers=SubscriptionViewers(source=FakeViewerSource()),
        collect_watchers=SubscriptionWatchers(source=FakeViewerSource()),
        dataset_watchers=DatasetWatchers(source=FakeViewerSource()),
        lease=cast(Lease, LedgerLease(ledger=ledger)),
    )


def _worker_leases(ledger: list[str]) -> WorkerLeases:
    """构造后台任务角色专用的替身租约集合。Args: ledger。"""
    return WorkerLeases(
        ac_publish=cast(Lease, LedgerLease(ledger=ledger)),
        ac_daily=cast(Lease, LedgerLease(ledger=ledger)),
        dataset=cast(Lease, LedgerLease(ledger=ledger)),
        dataset_retention=cast(Lease, LedgerLease(ledger=ledger)),
        modeling_retention=cast(Lease, LedgerLease(ledger=ledger)),
        report_scheduler=cast(Lease, LedgerLease(ledger=ledger)),
        redis=cast(Redis, FakeDependency("lease_redis", ledger)),
    )


def build_container(ledger: list[str], *, settings: Settings) -> Container:
    """一个装着假依赖的组合根。

    Args: ledger, settings。
    """
    return Container(
        settings=settings,
        database=cast(Database, FakeDependency("database", ledger)),
        ac_source=cast(ReadOnlySqlSource, FakeDependency("ac_source", ledger)),
        stream=cast(RedisStream, FakeDependency("stream", ledger)),
        cache=cast(Cache, FakeDependency("cache", ledger)),
        idempotency=_idempotency(InMemoryCache()),
        module_catalog=load_module_catalog(),
        points=StaticPointCatalog(),
        history=FakeHistorySource(),
        history_database=cast(
            Database, FakeDependency("history_database", ledger)
        ),
        command_bus=_command_bus(),
        command_transport=cast(
            RedisCommandTransport, FakeDependency("command_bus", ledger)
        ),
        plan_notifier=PlanNotifier(
            publisher=FakeChannelPublisher(), channel=PLAN_CHANNEL
        ),
        pubsub=cast(PubSub, FakeDependency("pubsub", ledger)),
        snapshots=LedgerSnapshotSource(ledger=ledger),
        realtime=_realtime(),
        nodes=cast(OpcuaClient, FakeNodeWriter()),
        object_store=FakeObjectStore(),
        model_inference=InferencePool(),
        credential_cipher=SecretCipher("c" * 32, label="collect-credential"),
        dataset=dataset_parts(
            cast(Database, FakeDependency("backfill", ledger)),
            settings,
        ),
        publisher_parts=(
            _publisher_parts(ledger)
            if settings.app_role == ROLE_PUBLISHER
            else None
        ),
        worker_leases=(
            _worker_leases(ledger) if settings.app_role == ROLE_WORKER else None
        ),
    )
