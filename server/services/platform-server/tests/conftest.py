"""平台服务测试共用的数据库隔离夹具与签名身份头工具。"""

import os
import socket
import uuid
from collections.abc import AsyncIterator, Callable, Iterable
from dataclasses import dataclass
from datetime import datetime

import httpx
import pytest
from fastapi import FastAPI
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
)
from unit.collect_fakes import (
    FakeChannelPublisher,
    FakeCommandTransport,
    FakeHistorySource,
)
from unit.container_fakes import (
    CollectFakes,
    ExternalFakes,
    faked_container,
    recording_recompute,
)
from unit.database_fakes import MakerSessions, rollback_sessions
from unit.dataset_fakes import (
    FakeSetSink,
    RecordingRecomputeRunner,
)
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import (
    FakeAcSource,
    InMemoryStream,
    empty_stream,
    full_shape,
)

from lib.auth import (
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
    sign_named_context,
)
from lib.config import load_settings
from lib.db import Database, run_after_commit_hooks
from lib.idempotency import IdempotencyStore
from lib.logging import configure_logging
from lib.stream import RedisStream
from lib.testing import FakeObjectStore
from lib.utils.timeutils import utcnow
from platform_server.app import build_app
from platform_server.apps.assets.catalog import (
    ASSET_MANAGE,
    ASSET_VIEW,
    EFFECT_PLUGIN_MANAGE,
)
from platform_server.apps.assets.deps import (
    get_asset_sessions,
    get_object_store,
)
from platform_server.apps.collect.catalog import (
    COLLECT_MANAGE,
    COLLECT_OPERATE,
    COLLECT_VIEW,
)
from platform_server.apps.collect.services import (
    ReadOnlyHistorySource,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_MANAGE,
    DASHBOARD_VIEW,
)
from platform_server.apps.dashboard.deps import (
    get_validation_context as get_dashboard_validation_context,
)
from platform_server.apps.dashboard.services import (
    SUBSCRIPTION_SCHEMA,
    ReadOnlyViewerSource,
    StaticPointCatalog,
    ValidationContext,
)
from platform_server.apps.dataset import catalog as dataset_catalog
from platform_server.apps.dataset.deps import get_record_sessions
from platform_server.apps.dataset.services import (
    BackfillRunner,
)
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.deps import (
    get_ac_source_reader,
    get_node_writer,
    get_sessions,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.modeling import catalog as modeling_catalog
from platform_server.apps.modeling.deps import get_modeling_sessions
from platform_server.apps.report.catalog import REPORT_CODES
from platform_server.container import (
    _build_history_database,
)
from platform_server.deps import get_session, get_stream
from platform_server.settings import Settings

HEADER_TTL_S = 300  # 测试签名身份头的默认有效秒数
FULL_CODES = (  # 默认授予测试身份头的全量权限码集合
    *REPORT_CODES,
    AC_VIEW,
    AC_MANAGE,
    DASHBOARD_VIEW,
    DASHBOARD_EDIT,
    DASHBOARD_MANAGE,
    COLLECT_VIEW,
    COLLECT_OPERATE,
    COLLECT_MANAGE,
    ASSET_VIEW,
    ASSET_MANAGE,
    EFFECT_PLUGIN_MANAGE,
    dataset_catalog.DATASET_VIEW,
    dataset_catalog.DATASET_MANAGE,
    dataset_catalog.DATASET_RECORD_WRITE,
    dataset_catalog.DATASET_OVERRIDE,
    dataset_catalog.DATASET_BACKFILL,
    modeling_catalog.DATASET_RECORD_EXPORT,
    dataset_catalog.FORMULA_VIEW,
    dataset_catalog.FORMULA_MANAGE,
    modeling_catalog.MODELING_VIEW,
    modeling_catalog.MODELING_MANAGE,
    modeling_catalog.MODELING_RUN,
    modeling_catalog.MODELING_PUBLISH,
    "llm:view",
    "llm:manage",
)
# 大屏绑定测试使用的预设数据源标识
SEEDED_SOURCE_ID = "0192f0c0-0000-7000-8000-00000000abcd"
SEEDED_NODE_KEYS = frozenset(  # 大屏绑定测试预设点位键集合
    f"{SEEDED_SOURCE_ID}:{name}"
    for name in ("outlet_temp", "inlet_temp", "run_state")
)
SOURCE_TIMEZONE = "Asia/Shanghai"  # 测试用外部数据源时区
# 测试用预设对象名称列表
SEEDED_OBJECTS = ("KTStartData_K01", "KTStartData_K02", "KTStartData_K03")

SignHeaders = Callable[..., dict[str, str]]


@pytest.fixture
def stream() -> InMemoryStream:
    """提供空的进程内消息流测试替身。"""
    return InMemoryStream()


def _reachable(host: str, port: int) -> bool:
    """探测目标主机端口在短超时内是否可连接。Args: host, port。"""
    try:
        with socket.create_connection((host, port), timeout=2):
            return True
    except OSError:
        return False


@pytest.fixture(scope="session")
def settings() -> Settings:
    """加载测试环境配置，配置缺失时跳过测试。"""
    try:
        return load_settings(Settings)
    except Exception as error:
        pytest.skip(f"platform-server 配置不完整：{error}")


@pytest.fixture(scope="session", autouse=True)
def _logging() -> None:
    """初始化测试进程的结构化日志配置。"""
    configure_logging(
        service="platform-server",
        role="test",
        instance="test",
        level="ERROR",
        log_format="json",
    )


@pytest.fixture(scope="session")
def postgres_available(settings: Settings) -> bool:
    """判断当前环境是否可连接测试数据库。Args: settings。"""
    if os.getenv("PLATFORM_TEST_SKIP_DB") == "true":
        return False
    return _reachable(settings.postgres_host, settings.postgres_port)


@pytest.fixture
def _require_postgres(postgres_available: bool) -> None:
    """在测试数据库不可用时跳过当前用例。Args: postgres_available。"""
    if not postgres_available:
        pytest.skip("本机连不到 Postgres")


@pytest.fixture
def sign(settings: Settings) -> SignHeaders:
    """生成带合法签名的测试身份请求头构造函数。Args: settings。"""
    secret = settings.edge_signing_secret.get_secret_value()

    def make(
        codes: Iterable[str] = FULL_CODES,
        *,
        lifetime_s: int = HEADER_TTL_S,
        role: str = "admin",
        account_id: uuid.UUID | None = None,
    ) -> dict[str, str]:
        """按指定权限与身份属性构造签名请求头。

        Args: codes, lifetime_s, role, account_id。
        """
        user_id = str(account_id or uuid.uuid4())
        encoded_role = encode_identity(role)
        permissions = encode_permissions(codes)
        expires_at = int(utcnow().timestamp()) + lifetime_s
        context = SignedContext(
            user_id=user_id,
            role=encoded_role,
            permissions_b64=permissions,
            expires_at=expires_at,
        )
        username = encode_identity("测试员")
        return {
            "X-Auth-User-Id": user_id,
            "X-Auth-Username": username,
            "X-Auth-Role": encoded_role,
            "X-Auth-Permissions": permissions,
            "X-Auth-Exp": str(expires_at),
            "X-Auth-Sig": sign_context(secret, context),
            "X-Auth-Sig-V2": sign_named_context(secret, context, username),
        }

    return make


@pytest.fixture
def point_catalog() -> StaticPointCatalog:
    """提供包含预设点位键的静态点位目录替身。"""
    return StaticPointCatalog(known_keys=SEEDED_NODE_KEYS)


@pytest.fixture
def ac_source() -> FakeAcSource:
    """提供包含预设对象与本地时间跨度的空调外部数据源替身。"""
    shape = full_shape()
    return FakeAcSource(
        columns={name: dict(shape) for name in SEEDED_OBJECTS},
        shaped_objects=list(SEEDED_OBJECTS),
        extent=[
            {
                "range_start": datetime(2023, 1, 1, 8, 0),  # noqa: DTZ001
                "range_end": datetime(2026, 8, 12, 8, 0),  # noqa: DTZ001
            }
        ],
    )


def _session_override(
    maker: async_sessionmaker[AsyncSession],
) -> Callable[[], AsyncIterator[AsyncSession]]:
    """生成绑定到指定会话工厂的请求级数据库会话覆盖函数。Args: maker。"""

    async def override() -> AsyncIterator[AsyncSession]:
        """产出单个请求周期的数据库会话并在结束时提交或回滚。"""
        async with maker() as session:
            try:
                yield session
            except Exception:
                await session.rollback()
                raise
            else:
                await session.commit()
                await run_after_commit_hooks(session)

    return override


@dataclass
class AppContext:
    """测试应用客户端与共用事务连接的会话及外部替身集合。"""

    client: httpx.AsyncClient
    session: AsyncSession
    """素材字节的进程内替身；用例据它断言「搬没搬」「删没删」。"""
    object_store: FakeObjectStore
    idempotency: IdempotencyStore
    """台账报脏的进程内替身；用例据它断言「报没报脏」。"""
    dirty: FakeSetSink
    """回填的起跑口。⚠ 与应用同一个实例：端点用例据它看「起过没有」，
    而 `sessions` 就是用例那条回滚事务的会话工厂。"""
    backfill: BackfillRunner
    """重算的起跑口替身。用例 POST 之后调 `run_launched()` 才真跑。"""
    recompute: RecordingRecomputeRunner
    """用例那条回滚事务上的会话工厂。⚠ worker 侧的编排自己开短事务，用例要
    扮演一次 worker 就得把这个工厂交给它——另开一条连接的话，它看不见用例经
    HTTP 种下的数据，而现象是「运行说台账不存在」。"""
    sessions: MakerSessions


@pytest.fixture
async def history_source(
    settings: Settings, postgres_available: bool
) -> AsyncIterator[ReadOnlyHistorySource]:
    """提供连接真实数据库的只读归档数据源，并在结束后释放连接。

    Args: settings, postgres_available。
    """
    if not postgres_available:
        pytest.skip("本机连不到 Postgres")
    database = _build_history_database(settings)
    yield ReadOnlyHistorySource(database=database)
    await database.dispose()


@pytest.fixture
async def redis_url(settings: Settings) -> str:
    """返回当前环境可用的 Redis 连接地址，不可用时跳过测试。Args: settings。"""
    url = settings.url()
    client = Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
        url, socket_timeout=2, socket_connect_timeout=2
    )
    try:
        await client.ping()  # pyright: ignore[reportUnknownMemberType]
    except RedisError as error:
        pytest.skip(f"本机 Redis 不可用：{type(error).__name__}")
    finally:
        await client.aclose()
    return url


@pytest.fixture
async def viewer_source(
    settings: Settings, postgres_available: bool
) -> AsyncIterator[ReadOnlyViewerSource]:
    """提供连接真实数据库的只读订阅数据源，并在结束后释放连接。

    Args: settings, postgres_available。
    """
    if not postgres_available:
        pytest.skip("本机连不到 Postgres")
    database = Database(dsn=settings.dsn(), search_path=SUBSCRIPTION_SCHEMA)
    yield ReadOnlyViewerSource(database=database)
    await database.dispose()


@pytest.fixture
def collect_fakes() -> CollectFakes:
    """提供采集链路相关的空测试替身集合。"""
    return CollectFakes(
        bus=FakeCommandTransport(),
        plans=FakeChannelPublisher(),
        history=FakeHistorySource(),
    )


@pytest.fixture
def dirty_sink() -> FakeSetSink:
    """提供用于记录台账标脏事件的进程内集合替身。"""
    return FakeSetSink()


@pytest.fixture
def external_fakes(
    ac_source: FakeAcSource,
    point_catalog: StaticPointCatalog,
    collect_fakes: CollectFakes,
    node_writer: FakeNodeWriter,
    dirty_sink: FakeSetSink,
) -> ExternalFakes:
    """汇总应用测试所需的外部依赖替身。

    Args: ac_source, point_catalog, collect_fakes, node_writer, dirty_sink。
    """
    return ExternalFakes(
        ac_source=ac_source,
        points=point_catalog,
        collect=collect_fakes,
        nodes=node_writer,
        dirty=dirty_sink,
    )


@pytest.fixture
def node_writer() -> FakeNodeWriter:
    """提供空的节点写入器测试替身。"""
    return FakeNodeWriter()


def _wire_fakes(
    application: FastAPI,
    *,
    maker: async_sessionmaker[AsyncSession],
    fakes: ExternalFakes,
    validation: ValidationContext,
    object_store: FakeObjectStore,
) -> None:
    """将应用的外部依赖替换为隔离测试替身。

    Args: application, maker, fakes, validation, object_store。
    """
    application.dependency_overrides[get_session] = _session_override(maker)
    application.dependency_overrides[get_stream] = empty_stream
    application.dependency_overrides[get_object_store] = lambda: object_store
    application.dependency_overrides[get_ac_source_reader] = lambda: (
        AcSourceReader(source=fakes.ac_source, timezone=SOURCE_TIMEZONE)
    )
    application.dependency_overrides[get_node_writer] = lambda: fakes.nodes
    for opener in (
        get_sessions,
        get_modeling_sessions,
        get_asset_sessions,
        get_record_sessions,
    ):
        application.dependency_overrides[opener] = lambda: MakerSessions(maker)
    application.dependency_overrides[get_dashboard_validation_context] = (
        lambda: validation
    )


@pytest.fixture
async def app_context(
    settings: Settings,
    _require_postgres: None,
    sign: SignHeaders,
    external_fakes: ExternalFakes,
) -> AsyncIterator[AppContext]:
    """提供挂载回滚事务与外部替身的完整平台应用测试上下文。

    Args: settings, _require_postgres, sign, external_fakes。
    """
    application = build_app(settings)
    connection = await application.state.container.database.engine.connect()
    transaction = await connection.begin()
    maker = rollback_sessions(connection)
    container = faked_container(
        application.state.container, external_fakes, MakerSessions(maker)
    )
    application.state.container = container
    _wire_fakes(
        application,
        maker=maker,
        fakes=external_fakes,
        validation=ValidationContext(
            catalog=container.module_catalog, points=external_fakes.points
        ),
        object_store=(object_store := FakeObjectStore()),
    )
    transport = httpx.ASGITransport(app=application)
    async with (
        httpx.AsyncClient(
            transport=transport, base_url="http://platform-test", timeout=30
        ) as client,
        maker() as session,
    ):
        client.headers.update(sign())
        yield AppContext(
            client=client,
            session=session,
            object_store=object_store,
            idempotency=container.idempotency,
            dirty=external_fakes.dirty,
            backfill=container.dataset.backfill,
            recompute=recording_recompute(container),
            sessions=MakerSessions(maker),
        )
    await container.model_inference.close()
    await transaction.rollback()
    await connection.close()
    await container.realtime.close()
    await container.stream.close()
    await container.cache.close()
    await container.database.dispose()


@pytest.fixture
async def db_session(app_context: AppContext) -> AsyncSession:
    """返回测试上下文中共用的回滚事务数据库会话。Args: app_context。"""
    return app_context.session


@pytest.fixture
async def app_client(app_context: AppContext) -> httpx.AsyncClient:
    """返回默认携带全量权限身份头的测试 HTTP 客户端。Args: app_context。"""
    return app_context.client


@pytest.fixture
async def worker_sessions(app_context: AppContext) -> MakerSessions:
    """返回与测试上下文共用连接的会话工厂。Args: app_context。"""
    return app_context.sessions


@pytest.fixture
async def dirty_marks(app_context: AppContext) -> FakeSetSink:
    """返回与应用共享的台账标脏记录替身。Args: app_context。"""
    return app_context.dirty


@pytest.fixture
async def object_store(app_context: AppContext) -> FakeObjectStore:
    """返回与应用共享的对象存储测试替身。Args: app_context。"""
    return app_context.object_store


@pytest.fixture
async def training_stream(redis_url: str) -> AsyncIterator[RedisStream]:
    """提供连接可用 Redis 的训练任务流并在结束后关闭。Args: redis_url。"""
    stream = RedisStream(url=redis_url, should_delete_on_ack=True)
    try:
        yield stream
    finally:
        await stream.close()
