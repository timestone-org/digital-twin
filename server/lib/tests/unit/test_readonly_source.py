"""验证只读 SQL 数据源的装配参数、异常收敛、超时与标识符校验契约。"""

import time
from collections.abc import AsyncIterator, Sequence

import pytest
from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.pool import StaticPool

from lib.db import ReadOnlySqlSource, SourceProfile, quote_identifier
from lib.errors.base import DependencyUnavailable

DSN = "mssql+pymssql://svc:p%40ss@host.internal:1433/main"  # 示例连接串
MAX_IDENTIFIER = 128  # 标识符最大允许长度
STALL_S = 0.5  # 模拟连接阻塞时长（秒）


def _sqlite_engine(url: str) -> Engine:
    """创建进程内测试用数据库引擎。

    Args: url。
    """
    return create_engine(
        url,
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )


class SqliteFactory:
    """创建进程内测试引擎并记录收到的装配参数。"""

    def __init__(
        self, *, url: str = "sqlite://", connect_delay_s: float = 0.0
    ) -> None:
        """初始化测试引擎工厂。

        Args: url, connect_delay_s。
        """
        self.url = url
        self.connect_delay_s = connect_delay_s
        self.received: dict[str, object] = {}
        self.engine: Engine = _sqlite_engine("sqlite://")

    def __call__(self, url: str, **options: object) -> Engine:
        """记录装配参数并返回测试引擎。

        Args: url, options。
        """
        self.received = {"url": url, **options}
        self.engine = _sqlite_engine(self.url)
        if self.connect_delay_s > 0:
            event.listen(self.engine, "connect", self._stall)
        return self.engine

    def _stall(self, *_args: object) -> None:
        """按配置时长阻塞连接以模拟驱动无响应。

        Args: _args。
        """
        time.sleep(self.connect_delay_s)


def seed(engine: Engine, statements: Sequence[str]) -> None:
    """在测试引擎中执行初始化语句。

    Args: engine, statements。
    """
    with engine.connect() as connection:
        for statement in statements:
            connection.execute(text(statement))
        connection.commit()


@pytest.fixture
def factory() -> SqliteFactory:
    """提供测试引擎工厂夹具。"""
    return SqliteFactory()


@pytest.fixture
async def source(factory: SqliteFactory) -> AsyncIterator[ReadOnlySqlSource]:
    """提供并在用例结束后释放只读 SQL 数据源夹具。

    Args: factory。
    """
    handle = ReadOnlySqlSource(dsn=DSN, factory=factory)
    yield handle
    await handle.dispose()


def test_engine_is_assembled_with_the_configured_pool_and_timeouts() -> None:
    """验证数据源按配置传递连接池与超时参数。"""
    recorder = SqliteFactory()
    ReadOnlySqlSource(
        dsn=DSN,
        profile=SourceProfile(
            pool_size=3,
            pool_recycle_s=60,
            login_timeout_s=2.0,
            query_timeout_s=7.0,
            charset="CP936",
        ),
        factory=recorder,
    )
    assert recorder.received == {
        "url": DSN,
        "pool_size": 3,
        "pool_recycle": 60,
        "pool_pre_ping": True,
        "connect_args": {
            "login_timeout": 2,
            "timeout": 7,
            "charset": "CP936",
        },
    }


def test_charset_defaults_to_utf8_and_reaches_the_driver() -> None:
    """验证默认字符集为 UTF-8 并传递给驱动。"""
    recorder = SqliteFactory()
    ReadOnlySqlSource(dsn=DSN, factory=recorder)
    connect_args = recorder.received["connect_args"]
    assert isinstance(connect_args, dict)
    assert connect_args["charset"] == "UTF-8"


def test_sub_second_timeouts_round_up_to_a_whole_second() -> None:
    """验证不足一秒的超时参数会向上取整为整秒。"""
    recorder = SqliteFactory()
    ReadOnlySqlSource(
        dsn=DSN,
        profile=SourceProfile(login_timeout_s=0.2, query_timeout_s=0.3),
        factory=recorder,
    )
    assert recorder.received["connect_args"] == {
        "login_timeout": 1,
        "timeout": 1,
        "charset": "UTF-8",
    }


def test_pymssql_dsn_keeps_datetime_compatible_connect_args() -> None:
    """验证 pymssql 连接不注入 use_datetime2 以兼容 SQL Server datetime 列。"""
    recorder = SqliteFactory()
    ReadOnlySqlSource(dsn=DSN, factory=recorder)
    connect_args = recorder.received["connect_args"]
    assert isinstance(connect_args, dict)
    assert "use_datetime2" not in connect_args


def test_non_pymssql_dsn_omits_pymssql_specific_datetime2_flag() -> None:
    """验证非 pymssql 连接串不传递 use_datetime2 参数。"""
    recorder = SqliteFactory()
    ReadOnlySqlSource(
        dsn="postgresql+psycopg://user:pass@host.internal:5432/main",
        factory=recorder,
    )
    assert recorder.received["connect_args"] == {
        "login_timeout": 5,
        "timeout": 15,
        "charset": "UTF-8",
    }


def test_call_budget_covers_login_plus_query() -> None:
    """验证单次调用总预算覆盖登录与查询超时之和。"""
    profile = SourceProfile(login_timeout_s=5.0, query_timeout_s=15.0)
    assert profile.call_budget_s == 20.0


async def test_fetch_all_maps_rows_by_column_name(
    factory: SqliteFactory, source: ReadOnlySqlSource
) -> None:
    """验证查询结果按列名映射返回。

    Args: factory, source。
    """
    seed(
        factory.engine,
        [
            "CREATE TABLE samples (label text, reading real)",
            "INSERT INTO samples VALUES ('a', 1.5), ('b', 2.5)",
        ],
    )
    rows = await source.fetch_all(
        "SELECT label, reading FROM samples ORDER BY label", {}
    )
    assert rows == [
        {"label": "a", "reading": 1.5},
        {"label": "b", "reading": 2.5},
    ]


async def test_fetch_all_keeps_nulls_instead_of_folding_them_to_zero(
    factory: SqliteFactory, source: ReadOnlySqlSource
) -> None:
    """验证查询结果保留空值而不转换为零。

    Args: factory, source。
    """
    seed(
        factory.engine,
        [
            "CREATE TABLE samples (label text, reading real)",
            "INSERT INTO samples VALUES ('a', NULL)",
        ],
    )
    assert await source.fetch_all("SELECT reading FROM samples", {}) == [
        {"reading": None}
    ]


async def test_fetch_all_binds_values_instead_of_interpolating_them(
    source: ReadOnlySqlSource,
) -> None:
    """验证查询参数通过绑定传递而非字符串拼接。

    Args: source。
    """
    rows = await source.fetch_all(
        "SELECT :probe AS echoed", {"probe": "a' OR 1=1 --"}
    )
    assert rows == [{"echoed": "a' OR 1=1 --"}]


async def test_fetch_all_returns_an_empty_list_when_nothing_matches(
    factory: SqliteFactory, source: ReadOnlySqlSource
) -> None:
    """验证无匹配记录时查询返回空列表。

    Args: factory, source。
    """
    seed(factory.engine, ["CREATE TABLE samples (label text)"])
    assert await source.fetch_all("SELECT label FROM samples", {}) == []


async def test_driver_errors_are_wrapped_as_dependency_unavailable(
    source: ReadOnlySqlSource,
) -> None:
    """验证驱动异常被收敛为依赖不可用错误。

    Args: source。
    """
    with pytest.raises(DependencyUnavailable) as caught:
        await source.fetch_all("SELECT * FROM absent", {})
    assert caught.value.context == {"dependency": "sql-source"}
    assert caught.value.http_status == 503
    assert caught.value.is_retryable is True


async def test_a_call_that_outlives_its_budget_is_dependency_unavailable() -> (
    None
):
    """验证超出调用预算的查询会抛出依赖不可用错误。"""
    stalled = SqliteFactory(connect_delay_s=STALL_S)
    handle = ReadOnlySqlSource(
        dsn=DSN,
        profile=SourceProfile(login_timeout_s=0.01, query_timeout_s=0.01),
        factory=stalled,
    )
    with pytest.raises(DependencyUnavailable):
        await handle.fetch_all("SELECT 1 AS probe", {})


async def test_ping_is_true_when_the_source_answers(
    source: ReadOnlySqlSource,
) -> None:
    """验证数据源可达时探活返回真。

    Args: source。
    """
    assert await source.ping() is True


async def test_ping_returns_false_instead_of_raising() -> None:
    """验证数据源不可达时探活返回假而不抛异常。"""
    unreachable = SqliteFactory(url="sqlite:////nonexistent/dir/probe.db")
    handle = ReadOnlySqlSource(dsn=DSN, factory=unreachable)
    assert await handle.ping() is False
    await handle.dispose()


async def test_describe_columns_groups_data_types_by_object(
    factory: SqliteFactory, source: ReadOnlySqlSource
) -> None:
    """验证列信息查询按对象名分组返回数据类型。

    Args: factory, source。
    """
    seed(
        factory.engine,
        [
            "ATTACH DATABASE ':memory:' AS INFORMATION_SCHEMA",
            "CREATE TABLE INFORMATION_SCHEMA.COLUMNS"
            " (TABLE_NAME text, COLUMN_NAME text, DATA_TYPE text)",
            "INSERT INTO INFORMATION_SCHEMA.COLUMNS VALUES"
            " ('one', 'stamp', 'datetime'), ('one', 'reading', 'float'),"
            " ('two', 'stamp', 'datetime'), ('three', 'label', 'nvarchar')",
        ],
    )
    assert await source.describe_columns(["one", "two"]) == {
        "one": {"stamp": "datetime", "reading": "float"},
        "two": {"stamp": "datetime"},
    }


async def test_describe_columns_asks_nothing_when_given_no_names(
    source: ReadOnlySqlSource,
) -> None:
    """验证对象名列表为空时列信息查询直接返回空字典。

    Args: source。
    """
    assert await source.describe_columns([]) == {}


async def test_dispose_closes_the_pool(
    factory: SqliteFactory, source: ReadOnlySqlSource
) -> None:
    """验证释放操作会关闭底层连接池。

    Args: factory, source。
    """
    closed: list[str] = []
    event.listen(
        factory.engine, "engine_disposed", lambda _engine: closed.append("once")
    )
    await source.dispose()
    assert closed == ["once"]


def test_quote_identifier_wraps_a_bare_name_in_brackets() -> None:
    """验证合法标识符会被方括号包裹。"""
    assert quote_identifier("Data_01") == "[Data_01]"


def test_quote_identifier_accepts_the_longest_allowed_name() -> None:
    """验证最大允许长度的合法标识符可通过校验。"""
    name = "a" * MAX_IDENTIFIER
    assert quote_identifier(name) == f"[{name}]"


@pytest.mark.parametrize(
    "name",
    ["a-b", "a b", "a;drop", "K01\n", "", "a" * (MAX_IDENTIFIER + 1)],
    ids=["hyphen", "space", "statement", "newline", "empty", "too-long"],
)
def test_quote_identifier_rejects_anything_outside_the_whitelist(
    name: str,
) -> None:
    """验证白名单外的标识符会被拒绝。

    Args: name。
    """
    with pytest.raises(ValueError, match="标识符不合法"):
        quote_identifier(name)
