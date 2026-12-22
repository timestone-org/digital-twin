"""验证 TDengine 适配器、错误分类、时间转义与异步连接池客户端契约。"""

from __future__ import annotations

import asyncio
import importlib
import threading
from datetime import UTC, datetime, timedelta, timezone
from types import ModuleType

import pytest
from pydantic import SecretStr, ValidationError
from pydantic_settings import SettingsConfigDict

from lib.config import AppSettings, RelationalDbSettings, TimeSeriesDbSettings
from lib.db import (
    TDENGINE_CAPABILITIES,
    AsyncTdengineClient,
    PoolProfile,
    TdengineAdapter,
    TdengineColumnParam,
    TdengineError,
    TdengineErrorKind,
    TdengineStmt2Batch,
    TdengineTagParam,
    TdengineValueKind,
    TimeSeriesEndpoint,
    classify_tdengine_error,
    datetime_to_us,
    get_timeseries_adapter,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
    quote_tdengine_str,
    resolve_timeseries_adapter,
)
from lib.db.timeseries import tdengine_client, tdengine_driver
from unit.tdengine_fakes import FakeConnection, FakeDriver, FakeResult


class _TdengineSettingsSample(
    AppSettings, RelationalDbSettings, TimeSeriesDbSettings
):
    """用于验证 TDengine 独立时序配置装配的测试设置类。"""

    model_config = SettingsConfigDict(
        env_prefix="TDTEST_", env_file=None, extra="ignore", frozen=True
    )
    db_schema: str = "app"
    timeseries_schema: str = "app"


def test_tdengine_adapter_url_connect_args_and_settings() -> None:
    """验证 TdengineAdapter 连接串构造、连接参数、注册解析与配置集成。"""
    adapter = TdengineAdapter()
    assert adapter.name == "tdengine"
    assert adapter.backend_names == ("taosws", "tdengine")
    assert adapter.default_port == 6041
    assert adapter.capabilities == TDENGINE_CAPABILITIES
    assert adapter.has_sqlalchemy_engine is False
    assert get_timeseries_adapter("tdengine").name == "tdengine"
    assert (
        resolve_timeseries_adapter("taosws://u:p@h:6041/db").name == "tdengine"
    )
    assert (
        resolve_timeseries_adapter("tdengine://u:p@h:6041/db").name
        == "tdengine"
    )

    full_url = adapter.build_async_url(
        TimeSeriesEndpoint(
            host="ts.internal",
            port=6041,
            user="u@1",
            password="p/s:1",
            database="metrics_db",
            driver="taosws",
            options=(("timezone", "UTC"), ("conn_timeout", "5")),
        )
    )
    assert full_url == (
        "taosws://u%401:p%2Fs%3A1@ts.internal:6041/metrics_db"
        "?timezone=UTC&conn_timeout=5"
    )
    root_url = adapter.build_async_url(
        TimeSeriesEndpoint(
            host="ts.internal",
            port=6041,
            user="root",
            password="secret",
            database="",
        )
    )
    assert root_url == "taosws://root:secret@ts.internal:6041"
    with pytest.raises(ValueError, match="不支持的 TDengine 驱动"):
        adapter.build_async_url(
            TimeSeriesEndpoint("h", 6041, "u", "p", "db", driver="asyncpg")
        )

    assert adapter.build_connect_args(
        PoolProfile(connect_timeout_s=2.3, statement_timeout_ms=1500),
        search_path="ignored",
    ) == {
        "conn_timeout": 3,
        "read_timeout": 2,
        "write_timeout": 2,
        "timezone": "UTC",
    }
    assert (
        adapter.session_init_statements(PoolProfile(), search_path=None) == ()
    )

    settings = _TdengineSettingsSample(
        db_host="pg.internal",
        db_user="app",
        db_password=SecretStr("rel"),
        db_name="main",
        timeseries_engine="tdengine",
        timeseries_host="td.internal",
        timeseries_user="root",
        timeseries_password=SecretStr("td-pass"),
        timeseries_db="ts_prod",
    )
    assert settings.resolved_timeseries_port() == 6041
    assert (
        settings.timeseries_dsn()
        == "taosws://root:td-pass@td.internal:6041/ts_prod"
    )
    endpoint = settings.timeseries_endpoint()
    assert endpoint is not None
    assert endpoint.port == 6041
    with pytest.raises(ValidationError, match="显式配置独立连接参数"):
        _TdengineSettingsSample(
            db_host="pg.internal",
            db_user="app",
            db_password=SecretStr("rel"),
            db_name="main",
            timeseries_engine="tdengine",
        )


@pytest.mark.parametrize(
    ("error", "is_write", "expected"),
    [
        (TimeoutError("late"), False, (TdengineErrorKind.TIMEOUT, None, True)),
        (TimeoutError("late"), True, (TdengineErrorKind.TIMEOUT, None, False)),
        (
            RuntimeError("[0xE004] ws timeout"),
            False,
            (TdengineErrorKind.TIMEOUT, 0xE004, True),
        ),
        (
            RuntimeError("[0xE004] ws timeout"),
            True,
            (TdengineErrorKind.TIMEOUT, 0xE004, False),
        ),
        (
            RuntimeError("[0x0357] auth"),
            False,
            (TdengineErrorKind.AUTH, 0x0357, False),
        ),
        (
            RuntimeError("[0x0388] db"),
            False,
            (TdengineErrorKind.DATABASE_NOT_FOUND, 0x0388, False),
        ),
        (
            RuntimeError("[0x2603] tbl"),
            False,
            (TdengineErrorKind.TABLE_NOT_FOUND, 0x2603, False),
        ),
        (
            RuntimeError("[0x2662] tbl"),
            False,
            (TdengineErrorKind.TABLE_NOT_FOUND, 0x2662, False),
        ),
        (
            RuntimeError("[0x060B] range"),
            False,
            (TdengineErrorKind.DATA_ERROR, 0x060B, False),
        ),
        (
            ValueError("bad"),
            False,
            (TdengineErrorKind.DATA_ERROR, None, False),
        ),
        (
            RuntimeError("[0xE001] refused"),
            False,
            (TdengineErrorKind.CONNECTION, 0xE001, True),
        ),
        (
            RuntimeError("[0xE001] refused"),
            True,
            (TdengineErrorKind.CONNECTION, 0xE001, False),
        ),
        (
            RuntimeError("Connection already closed"),
            True,
            (TdengineErrorKind.CONNECTION, None, False),
        ),
        (
            RuntimeError("unexpected"),
            False,
            (TdengineErrorKind.UNKNOWN, None, False),
        ),
    ],
)
def test_error_classification_matrix(
    error: BaseException,
    is_write: bool,
    expected: tuple[TdengineErrorKind, int | None, bool],
) -> None:
    """验证各类驱动厂商码与异常在读写场景下的分类和可重试标记。

    Args: error, is_write, expected。
    """
    assert classify_tdengine_error(error, is_write=is_write) == expected


def test_error_driver_type_names_and_properties() -> None:
    """验证按驱动异常类型名分类及 TdengineError 便捷只读属性。"""
    programming_type = type("ProgrammingError", (Exception,), {})
    conn_type = type("ConnectionError", (Exception,), {})
    assert classify_tdengine_error(programming_type("bad")) == (
        TdengineErrorKind.DATA_ERROR,
        None,
        False,
    )
    assert classify_tdengine_error(conn_type("lost"), is_write=False) == (
        TdengineErrorKind.CONNECTION,
        None,
        True,
    )

    missing_table = TdengineError(
        "表不存在",
        kind=TdengineErrorKind.TABLE_NOT_FOUND,
        vendor_code=0x2603,
        context={"extra": "yes"},
    )
    assert missing_table.is_table_not_found is True
    assert missing_table.is_data_error is False
    assert missing_table.is_connection_error is False
    assert missing_table.context["vendor_code"] == "0x2603"
    assert missing_table.context["extra"] == "yes"

    data_error = TdengineError("列越界", kind=TdengineErrorKind.DATA_ERROR)
    assert data_error.is_data_error is True
    assert "vendor_code" not in data_error.context

    timeout_error = TdengineError(
        "超时", kind=TdengineErrorKind.TIMEOUT, is_retryable=True
    )
    assert timeout_error.is_connection_error is True
    assert timeout_error.is_retryable is True


def test_timestamp_precision_and_sql_quoting_helpers() -> None:
    """验证整数微秒换算、时间戳解析及标识符与字符串转义边界。"""
    epoch = datetime(1970, 1, 1, tzinfo=UTC)
    assert datetime_to_us(epoch) == 0
    assert datetime_to_us(datetime(1970, 1, 1, 0, 0, 0, 1, tzinfo=UTC)) == 1
    assert datetime_to_us(epoch.replace(tzinfo=None)) == 0
    future = datetime(2099, 12, 31, 23, 59, 59, 999999, tzinfo=UTC)
    assert parse_tdengine_timestamp(datetime_to_us(future)) == future

    shanghai = timezone(timedelta(hours=8))
    local_moment = datetime(2026, 6, 15, 16, 0, 0, 1500, tzinfo=shanghai)
    expected_utc = datetime(2026, 6, 15, 8, 0, 0, 1500, tzinfo=UTC)
    assert datetime_to_us(local_moment) == datetime_to_us(expected_utc)
    assert parse_tdengine_timestamp(local_moment) == expected_utc
    assert (
        parse_tdengine_timestamp("2026-06-15 08:00:00.001500 UTC")
        == expected_utc
    )
    assert parse_tdengine_timestamp("2026-06-15 08:00:00 UTC") == datetime(
        2026, 6, 15, 8, 0, 0, tzinfo=UTC
    )
    assert (
        parse_tdengine_timestamp("2026-06-15T08:00:00.001500 UTC")
        == expected_utc
    )
    assert (
        parse_tdengine_timestamp("2026-06-15 08:00:00,001500 UTC")
        == expected_utc
    )
    assert parse_tdengine_timestamp(" 2026-06-15 08:00:00.123 UTC") == (
        datetime(2026, 6, 15, 8, 0, 0, 123000, tzinfo=UTC)
    )
    assert parse_tdengine_timestamp(" 2026-06-15 08:00:00.123 UTC ") == (
        datetime(2026, 6, 15, 8, 0, 0, 123000, tzinfo=UTC)
    )
    assert (
        parse_tdengine_timestamp("2026-06-15T16:00:00.001500+08:00")
        == expected_utc
    )
    assert (
        parse_tdengine_timestamp("2026-06-15T08:00:00.001500Z") == expected_utc
    )

    with pytest.raises(ValueError, match="不能为空"):
        parse_tdengine_timestamp("   ")
    with pytest.raises(ValueError, match=r"day is out of range|invalid"):
        parse_tdengine_timestamp("2026-02-30 08:00:00.000000 UTC")
    with pytest.raises(TypeError, match="不支持的时间戳类型"):
        parse_tdengine_timestamp(True)
    with pytest.raises(TypeError, match="不支持的时间戳类型"):
        parse_tdengine_timestamp(12.34)

    assert quote_tdengine_ident("valid_table_01") == "`valid_table_01`"
    for invalid_ident in ("", "1bad", "a;DROP", "a" * 193, "bad-name"):
        with pytest.raises(ValueError, match="非法的 TDengine 标识符"):
            quote_tdengine_ident(invalid_ident)
    assert quote_tdengine_str("it's \\path") == "'it\\'s \\\\path'"
    with pytest.raises(ValueError, match="空字节"):
        quote_tdengine_str("bad\x00value")


def test_dsn_normalization_and_taosws_driver_bridge(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 DSN 规范化、真实 taosws 桥接转换及缺包或非法成员报错。

    Args: monkeypatch。
    """
    profile = PoolProfile(connect_timeout_s=4.2, statement_timeout_ms=9100)
    normalized = tdengine_client._normalize_dsn(
        "taosws://u:p@127.0.0.1:6041/db", profile
    )
    assert "timezone=UTC" in normalized
    assert "conn_timeout=5" in normalized
    assert "read_timeout=10" in normalized
    assert "write_timeout=10" in normalized

    preserved = tdengine_client._normalize_dsn(
        "taosws://u:p@127.0.0.1:6041/db?timezone=Asia%2FShanghai&conn_timeout=2",
        profile,
    )
    assert "timezone=Asia%2FShanghai" in preserved
    assert "conn_timeout=2" in preserved

    driver = tdengine_driver.load_taosws_driver()
    samples: tuple[tuple[TdengineValueKind, object], ...] = (
        ("timestamp_us", 1700000000000001),
        ("double", 1.25),
        ("varchar", "abc"),
        ("nchar", "中文"),
        ("varbinary", b"\x00\x01"),
        ("bool", True),
        ("bigint", 42),
    )
    tags = [driver.build_tag(kind, item) for kind, item in samples]
    columns = [
        driver.build_column(kind, (item, None)) for kind, item in samples
    ]
    assert driver.build_bind_param(
        table_name="child_a", tags=tags, columns=columns
    )
    assert driver.build_bind_param(
        table_name=None, tags=None, columns=columns[:1]
    )

    fake_module = ModuleType("taosws_fake")
    called_dsns: list[str] = []
    fake_module.__dict__["connect"] = lambda dsn: (
        called_dsns.append(dsn),
        FakeConnection(),
    )[1]
    fake_module.__dict__["PyPrecision"] = type(
        "PyPrecision", (), {"Microseconds": "us"}
    )
    for member in (
        "timestamp_to_tag",
        "double_to_tag",
        "varchar_to_tag",
        "nchar_to_tag",
        "varbinary_to_tag",
        "bool_to_tag",
        "big_int_to_tag",
        "micros_timestamps_to_column",
        "doubles_to_column",
        "varchar_to_column",
        "nchar_to_column",
        "varbinary_to_column",
        "bools_to_column",
        "big_ints_to_column",
        "stmt2_bind_param_view",
    ):
        fake_module.__dict__[member] = lambda *args, **kwargs: (args, kwargs)
    tdengine_driver._TaoswsDriver(fake_module).connect("taosws://u:p@h:6041")
    assert called_dsns == ["taosws://u:p@h:6041"]

    fake_module.__dict__["connect"] = "not-callable"
    with pytest.raises(TypeError, match="不可调用"):
        tdengine_driver._TaoswsDriver(fake_module)

    monkeypatch.setattr(
        importlib,
        "import_module",
        lambda _name: (_ for _ in ()).throw(ModuleNotFoundError("taosws")),
    )
    with pytest.raises(TdengineError) as missing_exc:
        tdengine_driver.load_taosws_driver()
    assert missing_exc.value.kind is TdengineErrorKind.CONNECTION
    assert missing_exc.value.is_retryable is False


async def test_client_query_reuse_recycle_and_stale_reconnect() -> None:
    """验证查询连接复用、过期回收、陈旧断线单次重连及非连接错误保池。"""
    stale = FakeConnection(
        query_outcomes=[
            FakeResult(("out",), ((10,),)),
            RuntimeError("[0xE001] broken pipe"),
        ]
    )
    fresh = FakeConnection(
        query_outcomes=[
            FakeResult(("out",), ((20,),)),
            RuntimeError("[0x2603] Table does not exist"),
            FakeResult(("out",), ((30,),)),
        ]
    )
    driver = FakeDriver([stale, fresh])
    client = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=2, pool_recycle_s=3600),
        driver=driver,
    )
    try:
        assert await client.query("SELECT 1") == [{"out": 10}]
        assert await client.query("SELECT 2") == [{"out": 20}]
        assert stale.is_closed is True
        assert len(driver.created) == 2

        with pytest.raises(TdengineError) as missing:
            await client.query("SELECT * FROM missing_child")
        assert missing.value.is_table_not_found is True
        assert fresh.is_closed is False
        assert await client.query("SELECT 3") == [{"out": 30}]
        assert len(driver.created) == 2
    finally:
        await client.dispose()

    recycled_one, recycled_two = FakeConnection(), FakeConnection()
    recycle_driver = FakeDriver([recycled_one, recycled_two])
    recycle_client = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1, pool_recycle_s=0),
        driver=recycle_driver,
    )
    try:
        await recycle_client.query("SELECT 1")
        await recycle_client.query("SELECT 2")
        assert recycled_one.is_closed is True
        assert len(recycle_driver.created) == 2
    finally:
        await recycle_client.dispose()


async def test_client_read_retry_boundaries_and_connect_failure() -> None:
    """验证首次新连失败不重试、重连仍败按错误分类处置及建连失败透传。"""
    fresh_fail = FakeConnection(
        query_outcomes=[RuntimeError("[0xE001] refused")]
    )
    client_fresh = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=FakeDriver([fresh_fail]),
    )
    try:
        with pytest.raises(TdengineError) as exc_info:
            await client_fresh.query("SELECT 1")
        assert exc_info.value.is_retryable is True
        assert fresh_fail.is_closed is True
    finally:
        await client_fresh.dispose()

    stale_one = FakeConnection(
        query_outcomes=[
            FakeResult(("ok",), ((1,),)),
            RuntimeError("[0xE001] dropped"),
        ]
    )
    retry_conn_fail = FakeConnection(
        query_outcomes=[RuntimeError("[0xE001] still down")]
    )
    client_double = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=FakeDriver([stale_one, retry_conn_fail]),
    )
    try:
        await client_double.query("SELECT 1")
        with pytest.raises(TdengineError) as doubled:
            await client_double.query("SELECT 2")
        assert doubled.value.kind is TdengineErrorKind.CONNECTION
        assert retry_conn_fail.is_closed is True
    finally:
        await client_double.dispose()

    stale_two = FakeConnection(
        query_outcomes=[
            FakeResult(("ok",), ((1,),)),
            RuntimeError("[0xE001] dropped"),
        ]
    )
    retry_data_fail = FakeConnection(
        query_outcomes=[RuntimeError("[0x2600] syntax error")]
    )
    client_retry_data = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=FakeDriver([stale_two, retry_data_fail]),
    )
    try:
        await client_retry_data.query("SELECT 1")
        with pytest.raises(TdengineError) as retry_err:
            await client_retry_data.query("SELECT BAD")
        assert retry_err.value.is_data_error is True
        assert retry_data_fail.is_closed is False
    finally:
        await client_retry_data.dispose()

    connect_fail = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=FakeDriver([OSError("unreachable")]),
    )
    try:
        with pytest.raises(TdengineError) as conn_err:
            await connect_fail.query("SELECT 1")
        assert conn_err.value.kind is TdengineErrorKind.CONNECTION
    finally:
        await connect_fail.dispose()

    direct_err = TdengineError(
        "驱动缺失", kind=TdengineErrorKind.CONNECTION, is_retryable=False
    )
    passthrough = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=FakeDriver([direct_err]),
    )
    try:
        with pytest.raises(TdengineError) as raised:
            await passthrough.query("SELECT 1")
        assert raised.value is direct_err
    finally:
        await passthrough.dispose()


async def test_client_write_never_retries_and_stmt2_handle_cache() -> None:
    """验证写操作严禁重试、STMT2 句柄复用、缓存淘汰及异常销毁契约。"""
    writer_conn = FakeConnection(
        execute_outcomes=[
            3,
            RuntimeError("[0x2653] too long"),
            RuntimeError("[0xE001] dropped"),
        ]
    )
    backup_conn = FakeConnection(stmt2_affected=2)
    driver = FakeDriver([writer_conn, backup_conn])
    client = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=driver,
    )
    batch = TdengineStmt2Batch(
        table_name="child_1",
        tags=(TdengineTagParam("varchar", "src"),),
        columns=(
            TdengineColumnParam("timestamp_us", (1700000000000001,)),
            TdengineColumnParam("double", (1.5,)),
        ),
    )
    tagless = TdengineStmt2Batch(
        table_name=None,
        tags=(),
        columns=(TdengineColumnParam("timestamp_us", (1700000000000002,)),),
    )
    try:
        assert await client.execute("CREATE DATABASE IF NOT EXISTS d") == 3
        with pytest.raises(TdengineError) as data_exc:
            await client.execute("INSERT BAD")
        assert data_exc.value.is_data_error is True
        assert writer_conn.is_closed is False

        with pytest.raises(TdengineError) as write_conn_exc:
            await client.execute("INSERT LOST")
        assert write_conn_exc.value.is_retryable is False
        assert writer_conn.is_closed is True
        assert len(driver.created) == 1

        assert await client.stmt2_insert("INSERT ...", ()) == 0
        sql = "INSERT INTO ? USING `s` TAGS (?) VALUES (?, ?)"
        assert await client.stmt2_insert(sql, (batch,)) == 2
        assert await client.stmt2_insert(sql, (batch, tagless)) == 2
        assert len(backup_conn.statements) == 1
        assert backup_conn.statements[0].prepare_calls == 1
        assert len(backup_conn.statements[0].bound_batches) == 2

        for ordinal in range(tdengine_client._MAX_CACHED_STMTS + 1):
            await client.stmt2_insert(f"INSERT_{ordinal}", (tagless,))
        assert backup_conn.statements[0].is_closed is True

        backup_conn.stmt2_execute_error = RuntimeError("[0xE001] ws reset")
        with pytest.raises(TdengineError) as stmt_err:
            await client.stmt2_insert("INSERT_1", (tagless,))
        assert stmt_err.value.is_retryable is False
        assert backup_conn.is_closed is True
        assert all(item.is_closed for item in backup_conn.statements)
    finally:
        await client.dispose()

    bad_param = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=FakeDriver(is_tag_failing=True),
    )
    try:
        with pytest.raises(TdengineError) as param_err:
            await bad_param.stmt2_insert("INSERT ...", (batch,))
        assert param_err.value.is_data_error is True
    finally:
        await bad_param.dispose()


async def test_client_timeout_cancellation_ping_dispose_and_lazy_driver(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证超时放弃淘汰连接、取消安全、探针状态、幂等释放与懒加载驱动。

    Args: monkeypatch。
    """
    read_gate, read_entered = threading.Event(), threading.Event()
    write_gate, write_entered = threading.Event(), threading.Event()
    cancel_gate, cancel_entered = threading.Event(), threading.Event()
    slow_read = FakeConnection(gate=read_gate, entered=read_entered)
    slow_write = FakeConnection(gate=write_gate, entered=write_entered)
    slow_cancel = FakeConnection(gate=cancel_gate, entered=cancel_entered)
    closing_fail = FakeConnection(is_close_failing=True)

    client = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=2),
        driver=FakeDriver([slow_read, slow_write, slow_cancel, closing_fail]),
    )
    try:
        with pytest.raises(TdengineError) as read_timeout:
            await client.query("SELECT SLOW", timeout_s=0.03)
        assert read_timeout.value.kind is TdengineErrorKind.TIMEOUT
        assert read_timeout.value.is_retryable is True
        read_gate.set()
        assert slow_read.closed_event.wait(timeout=2.0)

        with pytest.raises(TdengineError) as write_timeout:
            await client.execute("INSERT SLOW", timeout_s=0.03)
        assert write_timeout.value.kind is TdengineErrorKind.TIMEOUT
        assert write_timeout.value.is_retryable is False
        write_gate.set()
        assert slow_write.closed_event.wait(timeout=2.0)

        task = asyncio.create_task(client.query("SELECT CANCEL"))
        await asyncio.to_thread(cancel_entered.wait, 2.0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        cancel_gate.set()
        assert slow_cancel.closed_event.wait(timeout=2.0)

        assert await client.ping() is True
        await client.stmt2_insert(
            "INSERT_CLEAN",
            (
                TdengineStmt2Batch(
                    table_name=None,
                    tags=(),
                    columns=(TdengineColumnParam("bigint", (1,)),),
                ),
            ),
        )
    finally:
        await client.dispose()
        await client.dispose()

    assert closing_fail.is_closed is True
    assert await client.ping() is False
    for coro in (
        client.query("SELECT 1"),
        client.execute("DROP TABLE t"),
        client.stmt2_insert("INSERT ...", ()),
    ):
        with pytest.raises(TdengineError) as closed_err:
            await coro
        assert closed_err.value.kind is TdengineErrorKind.CONNECTION

    ping_fail = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=FakeDriver([OSError("down")]),
    )
    try:
        assert await ping_fail.ping() is False
    finally:
        await ping_fail.dispose()

    lazy_driver = FakeDriver()
    monkeypatch.setattr(
        tdengine_client, "load_taosws_driver", lambda: lazy_driver
    )
    lazy_client = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
    )
    try:
        assert await lazy_client.ping() is True
        assert await lazy_client.query("SELECT 1") == [{"ok": 1}]
        assert len(lazy_driver.connect_dsns) == 1
    finally:
        await lazy_client.dispose()


async def test_client_query_rows_reconnect_timeout_and_errors() -> None:
    """验证 query_rows 返回原始元组、陈旧连接单次重连、超时与错误分类。"""
    stale = FakeConnection(
        query_outcomes=[
            FakeResult(("ts", "value"), (("2026-06-15 08:00:00 UTC", 1.5),)),
            RuntimeError("[0xE001] reset"),
        ]
    )
    fresh = FakeConnection(
        query_outcomes=[
            FakeResult(("ts", "value"), (("2026-06-15 08:00:01 UTC", 2.5),)),
            RuntimeError("[0x2603] missing"),
        ]
    )
    slow_gate, slow_entered = threading.Event(), threading.Event()
    slow = FakeConnection(gate=slow_gate, entered=slow_entered)
    client = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=2),
        driver=FakeDriver([stale, fresh, slow]),
    )
    try:
        columns, rows = await client.query_rows("SELECT ts, value FROM demo")
        assert columns == ("ts", "value")
        assert rows == [("2026-06-15 08:00:00 UTC", 1.5)]

        columns_retry, rows_retry = await client.query_rows("SELECT 2")
        assert stale.is_closed is True
        assert columns_retry == ("ts", "value")
        assert rows_retry == [("2026-06-15 08:00:01 UTC", 2.5)]

        with pytest.raises(TdengineError) as missing_exc:
            await client.query_rows("SELECT * FROM missing")
        assert missing_exc.value.is_table_not_found is True
        assert fresh.is_closed is False
    finally:
        await client.dispose()

    slow_client = AsyncTdengineClient(
        dsn="taosws://root:pw@127.0.0.1:6041/demo",
        profile=PoolProfile(pool_size=1),
        driver=FakeDriver([slow]),
    )
    try:
        with pytest.raises(TdengineError) as timeout_exc:
            await slow_client.query_rows("SELECT SLOW", timeout_s=0.03)
        assert timeout_exc.value.kind is TdengineErrorKind.TIMEOUT
        assert timeout_exc.value.is_retryable is True
        slow_gate.set()
        assert slow.closed_event.wait(timeout=2.0)
    finally:
        await slow_client.dispose()
