"""提供采集服务测试共用的 fixture、工厂函数与进程内假件。"""

import asyncio
import os
import socket
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from typing import Any
from uuid import UUID, uuid4

import pytest
from pydantic import SecretStr
from redis.asyncio import Redis
from redis.exceptions import RedisError

from collector_server.apps.collect.drivers.base import (
    BrowseItem,
    BrowseNotSupported,
    BrowsePage,
    DriverCapabilities,
    PointSpec,
    RejectedPoint,
    Sample,
    SubscribeResult,
    ValueSink,
)
from collector_server.apps.collect.runtime.session import SourceStatus
from collector_server.lease import RedisLease
from collector_server.settings import Settings
from collector_server.stream import StreamEntry, stream_key
from collectwire import (
    CollectPlan,
    PlanPoint,
    PlanSource,
)
from lib.db import Database, PoolProfile
from lib.logging import configure_logging

# 测试进程专用服务密钥
TEST_SERVICE_KEY = "collector-test-service-key-0123456789ab"
SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 默认数据源 ID

PointFactory = Callable[..., PlanPoint]
SourceFactory = Callable[..., PlanSource]
PlanFactory = Callable[..., CollectPlan]


@pytest.fixture(scope="session", autouse=True)
def _logging() -> None:
    """初始化测试会话日志配置。"""
    configure_logging(
        service="collector-server",
        role="test",
        instance="test",
        level="ERROR",
        log_format="json",
    )


@pytest.fixture
def settings() -> Settings:
    """提供不依赖环境变量的默认测试配置。"""
    return Settings(
        postgres_host="localhost",
        postgres_user="collector",
        postgres_password=SecretStr("collector"),
        postgres_db="collector",
        redis_host="localhost",
        edge_service_key=SecretStr(TEST_SERVICE_KEY),
    )


def _reachable(host: str, port: int) -> bool:
    """探测目标主机端口是否可连通。

    Args: host, port。
    """
    try:
        with socket.create_connection((host, port), timeout=2):
            return True
    except OSError:
        return False


def _env_settings() -> Settings:
    """根据环境变量与本地默认值构建测试配置。"""
    return Settings(
        postgres_host=os.getenv("COLLECT_POSTGRES_HOST", "localhost"),
        postgres_port=int(os.getenv("COLLECT_POSTGRES_PORT", "5432")),
        postgres_user=os.getenv("COLLECT_POSTGRES_USER", "dt"),
        postgres_password=SecretStr(
            os.getenv("COLLECT_POSTGRES_PASSWORD", "dt")
        ),
        postgres_db=os.getenv("COLLECT_POSTGRES_DB", "dt"),
        redis_host=os.getenv("COLLECT_REDIS_HOST", "localhost"),
        redis_port=int(os.getenv("COLLECT_REDIS_PORT", "6379")),
        redis_password=(
            SecretStr(os.environ["COLLECT_REDIS_PASSWORD"])
            if os.getenv("COLLECT_REDIS_PASSWORD")
            else None
        ),
        edge_service_key=SecretStr(TEST_SERVICE_KEY),
    )


@pytest.fixture(scope="session")
def live_settings() -> Settings:
    """提供指向本机测试依赖的会话配置。"""
    return _env_settings()


@pytest.fixture
async def redis_url(live_settings: Settings) -> str:
    """提供可用测试 Redis 的连接串，不可用时跳过用例。

    Args: live_settings。
    """
    url = live_settings.url()
    client = Redis.from_url(url, socket_timeout=2, socket_connect_timeout=2)
    try:
        await client.ping()
    except RedisError as error:
        pytest.skip(f"本机 Redis 不可用：{type(error).__name__}")
    finally:
        await client.aclose()
    return url


@pytest.fixture
async def snapshot_lease(redis_url: str) -> AsyncIterator[RedisLease]:
    """为单个快照用例提供独立的 Redis 租约。

    Args: redis_url。
    """
    lease = RedisLease(
        url=redis_url,
        key=f"collect:test:leader:{uuid4()}",
        token="snapshot-test",
        ttl_s=120,
    )
    try:
        assert await lease.acquire()
        yield lease
    finally:
        await lease.release()
        await lease.close()


@pytest.fixture
async def database(live_settings: Settings) -> AsyncIterator[Database]:
    """提供可用测试数据库连接句柄，不可用时跳过用例。

    Args: live_settings。
    """
    if not _reachable(live_settings.postgres_host, live_settings.postgres_port):
        pytest.skip("本机连不到 Postgres")
    opened = Database(
        dsn=live_settings.dsn(),
        profile=PoolProfile(),
        search_path=live_settings.postgres_schema,
    )
    if not await opened.ping():
        await opened.dispose()
        pytest.skip("本机 Postgres 连得上但用不了（凭据或库不对）")
    yield opened
    await opened.dispose()


def make_point(code: str = "outlet_temp", **overrides: object) -> PlanPoint:
    """构造测试用采集计划点位。

    Args: code, **overrides。
    """
    fields: dict[str, object] = {
        "point_code": code,
        "address": f"ns=2;s={code}",
        "sampling_interval_ms": 1000,
    }
    fields.update(overrides)
    return PlanPoint.model_validate(fields)


def make_source(source_id: UUID = SOURCE_ID, **overrides: object) -> PlanSource:
    """构造测试用采集计划数据源。

    Args: source_id, **overrides。
    """
    fields: dict[str, object] = {
        "source_id": source_id,
        "code": "line-1",
        "protocol": "opcua",
        "endpoint": "opc.tcp://127.0.0.1:4840/line-1",
        "points": (make_point(),),
    }
    fields.update(overrides)
    return PlanSource.model_validate(fields)


def make_plan(version: str = "v1", **overrides: object) -> CollectPlan:
    """构造测试用采集计划。

    Args: version, **overrides。
    """
    fields: dict[str, object] = {
        "version": version,
        "sources": (make_source(),),
    }
    fields.update(overrides)
    return CollectPlan.model_validate(fields)


class StaticPlan:
    """提供固定计划视图假件。"""

    def __init__(self, plan: CollectPlan | None = None) -> None:
        """初始化固定计划视图。

        Args: plan。
        """
        self._plan = plan

    @property
    def current(self) -> CollectPlan | None:
        """返回当前持有的采集计划。"""
        return self._plan

    def replace(self, plan: CollectPlan) -> None:
        """替换当前持有的采集计划。

        Args: plan。
        """
        self._plan = plan


class FakeArchiveStream:
    """提供可注入故障的进程内归档流假件。"""

    def __init__(self, *, length: int = 1) -> None:
        """初始化归档流假件。

        Args: length。
        """
        self.entries: dict[str, list[StreamEntry]] = {}
        self.appended: list[tuple[UUID, list[Mapping[str, object]]]] = []
        self.deleted: list[tuple[str, tuple[str, ...]]] = []
        self.maxlens: list[int] = []
        self.length = length
        self.append_error: Exception | None = None
        self.keys_error: Exception | None = None
        self.read_error: Exception | None = None
        self.delete_error: Exception | None = None
        self._next_id = 0

    def load(
        self, source_id: UUID, rows: Sequence[Mapping[str, object]]
    ) -> str:
        """向假归档流预置一条条目。

        Args: source_id, rows。
        """
        self._next_id += 1
        entry_id = f"{self._next_id}-0"
        key = stream_key(source_id)
        self.entries.setdefault(key, []).append(
            StreamEntry(entry_id=entry_id, rows=tuple(rows))
        )
        return entry_id

    async def append(
        self,
        source_id: UUID,
        rows: Sequence[Mapping[str, object]],
        *,
        maxlen: int,
    ) -> int:
        """追加归档条目并返回预设流长度。

        Args: source_id, rows, maxlen。
        """
        if self.append_error is not None:
            raise self.append_error
        self.appended.append((source_id, list(rows)))
        self.maxlens.append(maxlen)
        self.load(source_id, rows)
        return self.length

    async def keys(self) -> list[str]:
        """返回现有归档流键列表。"""
        if self.keys_error is not None:
            raise self.keys_error
        return sorted(self.entries)

    async def read(self, key: str, *, count: int) -> list[StreamEntry]:
        """读取指定归档流前若干条记录。

        Args: key, count。
        """
        if self.read_error is not None:
            raise self.read_error
        return self.entries.get(key, [])[:count]

    async def delete(self, key: str, entry_ids: Sequence[str]) -> int:
        """删除指定归档流中的条目。

        Args: key, entry_ids。
        """
        if self.delete_error is not None:
            raise self.delete_error
        self.deleted.append((key, tuple(entry_ids)))
        kept = [
            entry
            for entry in self.entries.get(key, [])
            if entry.entry_id not in set(entry_ids)
        ]
        self.entries[key] = kept
        return len(entry_ids)

    async def close(self) -> None:
        """关闭归档流假件。"""
        return None  # noqa: RET501


class RecordingStore:
    """提供记录写入批次的历史存储假件。"""

    def __init__(self) -> None:
        """初始化历史存储假件。"""
        self.batches: list[list[Mapping[str, Any]]] = []
        self.error: Exception | None = None

    @property
    def rows(self) -> list[Mapping[str, Any]]:
        """返回按写入顺序展开的全部记录。"""
        return [row for batch in self.batches for row in batch]

    async def store(self, rows: Sequence[Mapping[str, Any]]) -> int:
        """记录待写入批次并返回行数。

        Args: rows。
        """
        if self.error is not None:
            raise self.error
        self.batches.append(list(rows))
        return len(rows)


class RecordingReporter:
    """提供记录运行态上报的假件。"""

    def __init__(self) -> None:
        """初始化运行态上报假件。"""
        self.reported: list[SourceStatus] = []
        self.has_reported = asyncio.Event()

    async def report(self, status: SourceStatus) -> None:
        """记录一次数据源运行态上报。

        Args: status。
        """
        self.reported.append(status)
        self.has_reported.set()

    def states(self) -> list[str]:
        """按顺序返回已上报的状态名列表。"""
        return [status.state for status in self.reported]


class FakeDriver:
    """提供可注入故障与阻塞门控的进程内驱动假件。"""

    def __init__(
        self,
        *,
        capabilities: DriverCapabilities | None = None,
        connect_error: Exception | None = None,
        heartbeat_error: Exception | None = None,
    ) -> None:
        """初始化驱动假件。

        Args: capabilities, connect_error, heartbeat_error。
        """
        self.capabilities = capabilities or DriverCapabilities(
            is_subscribe_supported=True,
            is_browse_supported=True,
            is_write_supported=True,
        )
        self.connect_error = connect_error
        self.heartbeat_error = heartbeat_error
        self.loaded: list[str] = []
        self.subscribed: list[str] = []
        self.unsubscribed: list[str] = []
        self.reads: list[tuple[str, ...]] = []
        self.writes: list[tuple[str, object]] = []
        self.rejected: tuple[RejectedPoint, ...] = ()
        self.samples: list[Sample] = []
        self.items: list[BrowseItem] = []
        self.is_connected = False
        self.sink: ValueSink | None = None
        self.browsed: list[str | None] = []
        self.classified: list[BaseException] = []
        self.has_polled = asyncio.Event()
        self.has_entered_subscribe = asyncio.Event()
        self.subscribe_gate: asyncio.Event | None = None
        self.connect_gate: asyncio.Event | None = None
        self.has_entered_connect = asyncio.Event()
        self.disconnects = 0
        self.revoked = False

    def load_points(self, points: list[PointSpec]) -> int:
        """加载点位规格并返回数量。

        Args: points。
        """
        self.loaded = [point.point_code for point in points]
        return len(self.loaded)

    async def connect(self) -> None:
        """建立模拟连接。"""
        self.has_entered_connect.set()
        if self.connect_gate is not None:
            await self.connect_gate.wait()
        if self.connect_error is not None:
            raise self.connect_error
        self.is_connected = True

    async def disconnect(self) -> None:
        """断开模拟连接并累计断开次数。"""
        self.disconnects += 1
        self.is_connected = False

    def revoke(self) -> None:
        """标记模拟驱动的采集租约已被撤销。"""
        self.revoked = True

    async def healthcheck(self) -> None:
        """执行模拟健康检查。"""
        if self.heartbeat_error is not None:
            raise self.heartbeat_error

    async def subscribe(
        self, points: list[PointSpec], on_value: ValueSink
    ) -> SubscribeResult:
        """订阅指定点位并剔除已配置拒收的点位。

        Args: points, on_value。
        """
        self.sink = on_value
        codes = [point.point_code for point in points]
        self.subscribed.extend(codes)
        self.has_entered_subscribe.set()
        if self.subscribe_gate is not None:
            await self.subscribe_gate.wait()
        refused = {item.point_code for item in self.rejected}
        return SubscribeResult(
            accepted=tuple(code for code in codes if code not in refused),
            rejected=self.rejected,
        )

    async def unsubscribe(self, point_codes: list[str]) -> int:
        """取消订阅指定点位并返回数量。

        Args: point_codes。
        """
        self.unsubscribed.extend(point_codes)
        return len(point_codes)

    async def read_many(self, point_codes: list[str]) -> list[Sample]:
        """记录批量读取请求并返回预设采样。

        Args: point_codes。
        """
        self.reads.append(tuple(point_codes))
        self.has_polled.set()
        return self.samples

    async def write(self, point_code: str, value: object) -> None:
        """记录一次点位写值请求。

        Args: point_code, value。
        """
        self.writes.append((point_code, value))

    async def browse(self, parent: str | None) -> list[BrowseItem]:
        """浏览指定父节点下的地址项。

        Args: parent。
        """
        self.browsed.append(parent)
        if not self.capabilities.is_browse_supported:
            raise BrowseNotSupported("本协议没有地址空间")
        return self.items

    async def browse_page(
        self,
        parent: str | None,
        *,
        limit: int = 200,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """分页浏览指定父节点下的地址项。

        Args: parent, limit, continuation_token。
        """
        items = await self.browse(parent)
        offset = int(continuation_token or 0)
        token = str(offset + limit) if offset + limit < len(items) else None
        return BrowsePage(tuple(items[offset : offset + limit]), token)

    async def release_browse(self, continuation_token: str) -> None:
        """释放浏览游标令牌。

        Args: continuation_token。
        """
        del continuation_token

    def classify_error(self, error: BaseException) -> str:
        """记录异常并返回临时错误分类。

        Args: error。
        """
        self.classified.append(error)
        return "transient"


@pytest.fixture
def driver() -> FakeDriver:
    """提供默认成功的假驱动实例。"""
    return FakeDriver()


@pytest.fixture
def build_driver() -> type[FakeDriver]:
    """提供假驱动类型供用例按需构造。"""
    return FakeDriver


@pytest.fixture
def build_point() -> PointFactory:
    """提供测试用计划点位工厂。"""
    return make_point


@pytest.fixture
def build_source() -> SourceFactory:
    """提供测试用计划数据源工厂。"""
    return make_source


@pytest.fixture
def build_plan() -> PlanFactory:
    """提供测试用采集计划工厂。"""
    return make_plan


@pytest.fixture
def reporter() -> RecordingReporter:
    """提供运行态上报记录假件。"""
    return RecordingReporter()


@pytest.fixture
def source_id() -> UUID:
    """为单个用例提供唯一的数据源 ID。"""
    return uuid4()


@pytest.fixture
def archive_stream() -> FakeArchiveStream:
    """提供默认成功的假归档流实例。"""
    return FakeArchiveStream()


@pytest.fixture
def history_store() -> RecordingStore:
    """提供历史落库记录假件。"""
    return RecordingStore()


@pytest.fixture
def build_plan_view() -> type[StaticPlan]:
    """提供固定计划视图类型供用例按需构造。"""
    return StaticPlan
