"""验证多关系型数据库方言注册表、适配器、命名空间、可移植类型与迁移配置。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta, timezone
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import SecretStr, ValidationError
from pydantic_settings import SettingsConfigDict
from sqlalchemy import Column, MetaData, String, Table, select, text
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.dialects import postgresql as pg_dialect
from sqlalchemy.dialects import sqlite as sqlite_dialect
from sqlalchemy.schema import CreateIndex

from lib.config import RelationalDbSettings
from lib.db import (
    Database,
    DatabaseEndpoint,
    DialectIndex,
    DialectRegistry,
    DialectSql,
    DialectUniqueIndex,
    MigrationSpec,
    MySqlDialectAdapter,
    MySqlJsonArray,
    MySqlUtcDateTime,
    MySqlUuid,
    NamespaceConfig,
    PoolProfile,
    PostgresDialectAdapter,
    UnsupportedDialect,
    clock_default,
    get_dialect,
    json_array_default,
    json_object_default,
    portable_array,
    portable_json,
    portable_key_string,
    portable_uuid,
    resolve_dialect,
    run_service_migrations,
    set_migration_timeouts,
    supported_dialects,
    text_array_default,
    text_default,
    utc_datetime,
    utc_now,
    validate_namespace_identifier,
)


class _RelationalSample(RelationalDbSettings):
    """用于验证通用关系型配置基类的测试配置类。"""

    model_config = SettingsConfigDict(
        env_prefix="REL_", env_file=None, extra="ignore", frozen=True
    )
    db_schema: str = "sample"


class _CustomAdapter(MySqlDialectAdapter):
    """用于验证方言注册表扩展接口的自定义方言适配器。"""

    @property
    def name(self) -> str:
        """返回扩展方言名称。"""
        return "oceanbase_mysql"

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回扩展方言后端标识。"""
        return ("oceanbase",)


def _compile(expr: Any, dialect: Any) -> str:
    """在指定 SQLAlchemy 方言下编译 SQL 表达式为文本。

    Args: expr, dialect。
    """
    return str(expr.compile(dialect=dialect))


def test_dialect_registry_resolves_builtins_and_supports_custom_extension() -> (
    None
):
    """验证方言注册表支持内置方言解析与不可变自定义扩展。"""
    assert supported_dialects() == ("postgresql", "mysql")
    assert get_dialect("postgresql").default_port == 5432
    assert get_dialect("MYSQL").default_port == 3306
    assert (
        resolve_dialect("postgresql+asyncpg://u:p@h:5432/d").name
        == "postgresql"
    )
    assert resolve_dialect("mysql+aiomysql://u:p@h:3306/d").name == "mysql"
    custom = _CustomAdapter()
    extended = DialectRegistry().with_adapters(custom)
    assert extended.get("oceanbase_mysql") is custom
    assert extended.resolve("oceanbase://u:p@h:2881/d") is custom
    assert resolve_dialect("mysql://u:p@h/d", dialect=custom) is custom
    assert (
        resolve_dialect("postgresql://u:p@h/d", dialect="mysql").name == "mysql"
    )
    with pytest.raises(UnsupportedDialect):
        get_dialect("oracle")
    with pytest.raises(UnsupportedDialect):
        resolve_dialect("sqlite+aiosqlite:///:memory:")
    with pytest.raises(ValueError, match="重复注册"):
        DialectRegistry((PostgresDialectAdapter(), PostgresDialectAdapter()))


def test_postgres_and_mysql_adapters_build_urls_args_and_sql() -> None:
    """验证 PostgreSQL 与 MySQL 适配器生成的连接串、参数与方言 SQL。"""
    pg = PostgresDialectAdapter()
    my = MySqlDialectAdapter()
    endpoint = DatabaseEndpoint(
        host="db.local",
        port=5432,
        user="u@1",
        password="p:w/d",
        database="main",
    )
    assert (
        pg.build_async_url(endpoint)
        == "postgresql+asyncpg://u%401:p%3Aw%2Fd@db.local:5432/main"
    )
    mysql_endpoint = DatabaseEndpoint(
        host="db.local",
        port=3306,
        user="u@1",
        password="p:w/d",
        database="main",
    )
    assert (
        my.build_async_url(mysql_endpoint)
        == "mysql+aiomysql://u%401:p%3Aw%2Fd@db.local:3306/main?charset=utf8mb4"
    )
    profile = PoolProfile(
        connect_timeout_s=3.5, statement_timeout_ms=2500, lock_timeout_ms=1500
    )
    pg_args = pg.build_connect_args(profile, search_path="alpha")
    assert pg_args["timeout"] == 3.5
    assert pg_args["server_settings"]["search_path"] == "alpha"
    assert pg.session_init_statements(profile, search_path="alpha") == ()
    my_args = my.build_connect_args(profile, search_path="alpha")
    assert my_args == {
        "connect_timeout": 4,
        "charset": "utf8mb4",
        "autocommit": False,
    }
    my_inits = my.session_init_statements(profile, search_path=None)
    assert len(my_inits) == 1
    assert "time_zone = '+00:00'" in my_inits[0]
    assert "max_execution_time = 2500" in my_inits[0]
    assert "innodb_lock_wait_timeout = 2" in my_inits[0]
    assert "collation_connection = 'utf8mb4_0900_bin'" in my_inits[0]
    assert "ONLY_FULL_GROUP_BY" in my_inits[0]
    assert (
        pg.ensure_namespace_sql("alpha")
        == 'CREATE SCHEMA IF NOT EXISTS "alpha"'
    )
    assert (
        pg.drop_namespace_sql("alpha")
        == 'DROP SCHEMA IF EXISTS "alpha" CASCADE'
    )
    assert "CREATE DATABASE IF NOT EXISTS `alpha`" in my.ensure_namespace_sql(
        "alpha"
    )
    assert "utf8mb4_0900_bin" in my.ensure_namespace_sql("alpha")
    assert my.drop_namespace_sql("alpha") == "DROP DATABASE IF EXISTS `alpha`"
    assert "REPEATABLE READ" in pg.read_only_transaction_sql(
        is_repeatable_read=True
    )
    assert pg.read_only_transaction_sql() == "SET TRANSACTION READ ONLY"
    assert "REPEATABLE READ" in my.read_only_transaction_sql(
        is_repeatable_read=True
    )
    assert my.read_only_transaction_sql() == "SET TRANSACTION READ ONLY"
    assert len(pg.set_local_timeout_sql(statement_ms=1000, lock_ms=2000)) == 2
    assert len(my.set_local_timeout_sql(statement_ms=1000, lock_ms=2000)) == 2
    assert pg.set_local_timeout_sql() == ()
    assert my.set_local_timeout_sql() == ()
    pg_acq_sql, pg_acq_params = pg.session_lock_acquire_sql("deploy:lock")
    assert "pg_try_advisory_lock" in pg_acq_sql
    pg_rel_sql, pg_rel_params = pg.session_lock_release_sql("deploy:lock")
    assert "pg_advisory_unlock" in pg_rel_sql
    assert pg_acq_params == pg_rel_params
    assert pg.is_session_lock_acquired(True) is True
    assert pg.is_session_lock_acquired(False) is False
    my_acq_sql, my_acq_params = my.session_lock_acquire_sql(
        "k" * 80, timeout_s=2
    )
    assert "GET_LOCK" in my_acq_sql
    assert len(str(my_acq_params["lock_name"])) <= 64
    my_rel_sql, my_rel_params = my.session_lock_release_sql("short_key")
    assert "RELEASE_LOCK" in my_rel_sql
    assert my_rel_params["lock_name"] == "short_key"
    assert my.is_session_lock_acquired(1) is True
    assert my.is_session_lock_acquired(0) is False
    assert (
        _compile(pg.clock_expr(), pg_dialect.dialect()) == "clock_timestamp()"
    )
    assert _compile(my.clock_expr(), mysql_dialect.dialect()) == "SYSDATE(6)"


def test_namespace_config_resolves_all_three_modes_and_validates() -> None:
    """验证命名空间映射支持多模式、多库、单库及非法标识拒绝。"""
    multi_schema = NamespaceConfig(mode="multi_schema")
    assert multi_schema.resolve("core") == "core"
    assert multi_schema.translate_map(("core",)) == {}
    prefixed = NamespaceConfig(mode="multi_database", prefix="dt_")
    assert prefixed.resolve("core") == "dt_core"
    assert prefixed.translate_map(("core", "edge")) == {
        "core": "dt_core",
        "edge": "dt_edge",
    }
    single = NamespaceConfig(mode="single_schema", target_namespace="shared_db")
    assert single.resolve("core") == "shared_db"
    assert single.translate_map(("core", "shared_db")) == {"core": "shared_db"}
    with pytest.raises(ValueError, match="非法数据库命名空间标识"):
        validate_namespace_identifier("bad-name;drop")
    with pytest.raises(ValueError, match="非法命名空间前缀"):
        NamespaceConfig(prefix="bad-prefix!")
    with pytest.raises(ValueError, match="target_namespace"):
        NamespaceConfig(mode="single_schema")
    with pytest.raises(ValueError, match="非法数据库命名空间标识"):
        NamespaceConfig(mode="multi_schema", target_namespace="1bad")
    with pytest.raises(ValueError, match="长度超过"):
        NamespaceConfig(prefix="a" * 30).resolve("b" * 40)


def test_portable_types_and_dialect_sql_compile_across_dialects() -> None:
    """验证可移植列类型与方言 SQL 在 PostgreSQL 与 MySQL 下的编译和编解码。"""
    pg = pg_dialect.dialect()
    my = mysql_dialect.dialect()
    sq = sqlite_dialect.dialect()

    assert _compile(utc_now(), pg) == "now()"
    assert _compile(utc_now(), my) == "CURRENT_TIMESTAMP(6)"
    assert _compile(utc_now(), sq) == "CURRENT_TIMESTAMP"
    assert _compile(clock_default(), pg) == "clock_timestamp()"
    assert _compile(clock_default(), my) == "CURRENT_TIMESTAMP(6)"
    assert _compile(text_default(""), pg) == "''"
    assert _compile(text_default(""), my) == "('')"
    assert _compile(text_default("n/a"), pg) == "'n/a'"
    assert _compile(text_default("it's"), my) == "('it''s')"
    assert _compile(json_object_default(), pg) == "'{}'::jsonb"
    assert _compile(json_object_default(), my) == "(JSON_OBJECT())"
    assert _compile(json_array_default(), pg) == "'[]'::jsonb"
    assert _compile(json_array_default(), my) == "(JSON_ARRAY())"
    assert _compile(text_array_default(), pg) == "'{}'::text[]"
    assert _compile(text_array_default(), my) == "(JSON_ARRAY())"
    custom_sql = DialectSql(
        postgresql="a ~ '^[0-9]+$'",
        mysql="REGEXP_LIKE(a, '^[0-9]+$')",
        default="1 = 1",
        extra={"sqlite": "a GLOB '[0-9]*'"},
    )
    assert _compile(custom_sql, pg) == "a ~ '^[0-9]+$'"
    assert _compile(custom_sql, my) == "REGEXP_LIKE(a, '^[0-9]+$')"
    assert _compile(custom_sql, sq) == "a GLOB '[0-9]*'"
    assert (
        _compile(DialectSql(postgresql="p", mysql="m", default="d"), sq) == "d"
    )

    my_uuid = MySqlUuid()
    uuid_bind = my_uuid.bind_processor(my)
    uuid_result = my_uuid.result_processor(my, None)
    sample_id = uuid.uuid4()
    assert uuid_bind(sample_id) == str(sample_id)
    assert uuid_bind(str(sample_id)) == str(sample_id)
    assert uuid_bind(None) is None
    assert uuid_result(str(sample_id)) == sample_id
    assert uuid_result(sample_id) == sample_id
    assert uuid_result(None) is None

    my_dt = MySqlUtcDateTime()
    dt_bind = my_dt.bind_processor(my)
    dt_result = my_dt.result_processor(my, None)
    shanghai = timezone(timedelta(hours=8))
    aware = datetime(2026, 6, 1, 8, 30, 0, 123456, tzinfo=shanghai)
    naive_expected = datetime(2026, 6, 1, 0, 30, 0, 123456, tzinfo=UTC).replace(
        tzinfo=None
    )
    bound = dt_bind(aware)
    assert bound == naive_expected
    assert dt_bind(None) is None
    with pytest.raises(ValueError, match="不带时区"):
        dt_bind(naive_expected)
    assert dt_result(bound) == datetime(
        2026, 6, 1, 0, 30, 0, 123456, tzinfo=UTC
    )
    assert dt_result(aware) == datetime(
        2026, 6, 1, 0, 30, 0, 123456, tzinfo=UTC
    )
    assert dt_result("raw") == "raw"
    assert dt_result(None) is None

    text_array = portable_array(String)
    assert "VARCHAR[]" in text_array.compile(dialect=pg)
    assert text_array.compile(dialect=my) == "JSON"
    plain_json_array = MySqlJsonArray()
    plain_bind = plain_json_array.bind_processor(my)
    plain_result = plain_json_array.result_processor(my, None)
    encoded_plain = plain_bind(["a", "b"])
    assert plain_result(encoded_plain) == ["a", "b"]
    assert plain_bind(None) is None
    assert plain_result(None) is None

    uuid_json_array = MySqlJsonArray(is_frozen=True, is_uuid_items=True)
    uuid_arr_bind = uuid_json_array.bind_processor(my)
    uuid_arr_result = uuid_json_array.result_processor(my, None)
    encoded_uuids = uuid_arr_bind((sample_id,))
    assert uuid_arr_result(encoded_uuids) == (sample_id,)

    assert portable_uuid().compile(dialect=my).startswith("CHAR(36)")
    assert "DATETIME(6)" in utc_datetime().compile(dialect=my)
    assert portable_json().compile(dialect=pg) == "JSONB"
    assert portable_json().compile(dialect=my) == "JSON"
    assert portable_key_string(64).compile(dialect=pg) == "TEXT"
    assert portable_key_string(64).compile(dialect=my) == "VARCHAR(64)"


def test_dialect_indexes_and_json_array_bind_compile() -> None:
    """验证跨方言索引 DDL 与 MySQL JSON 数组绑定转换的编译结果。"""
    pg = pg_dialect.dialect()
    my = mysql_dialect.dialect()
    md = MetaData(schema="demo")
    tbl = Table(
        "items",
        md,
        Column("id", String(36), primary_key=True),
        Column("status", String(16)),
        Column("tags", portable_array(String)),
    )
    arr_select = select(tbl.c.id).where(tbl.c.tags == ["a", "b"])
    assert "CAST(" in _compile(arr_select, my)
    plain_idx = DialectIndex(
        "ix_items_status",
        tbl.c.status,
        mysql_expressions=("status(16)",),
        postgresql_where=text("status IS NOT NULL"),
    )
    uniq_idx = DialectUniqueIndex(
        "uq_items_active",
        tbl.c.id,
        postgresql_where=text("status = 'active'"),
        mysql_expressions=(
            "(CASE WHEN status = 'active' THEN id ELSE NULL END)",
        ),
    )
    plain_pg_ddl = str(CreateIndex(plain_idx).compile(dialect=pg))
    plain_my_ddl = str(CreateIndex(plain_idx).compile(dialect=my))
    uniq_pg_ddl = str(CreateIndex(uniq_idx).compile(dialect=pg))
    uniq_my_ddl = str(CreateIndex(uniq_idx).compile(dialect=my))
    assert "WHERE status IS NOT NULL" in plain_pg_ddl
    assert plain_my_ddl == (
        "CREATE INDEX ix_items_status ON demo.items (status(16))"
    )
    assert "CREATE UNIQUE INDEX" in uniq_pg_ddl
    assert "WHERE status = 'active'" in uniq_pg_ddl
    assert "CREATE UNIQUE INDEX uq_items_active ON demo.items" in uniq_my_ddl
    assert "CASE WHEN status = 'active'" in uniq_my_ddl
    plain_regular = DialectIndex("ix_plain", tbl.c.id, mysql_expressions=())
    assert "CREATE INDEX" in str(CreateIndex(plain_regular).compile(dialect=my))


def test_relational_db_settings_builds_urls_for_multiple_engines() -> None:
    """验证通用关系型配置基类支持多方言连接串、端口默认与命名空间解析。"""
    pg_settings = _RelationalSample(
        db_host="pg.local",
        db_user="app",
        db_password=SecretStr("s@cret"),
        db_name="main",
    )
    assert pg_settings.resolved_port() == 5432
    assert (
        pg_settings.dsn()
        == "postgresql+asyncpg://app:s%40cret@pg.local:5432/main"
    )
    assert pg_settings.db_target() == "postgresql://pg.local:5432/main"
    assert pg_settings.namespace_config().mode == "multi_schema"

    my_settings = _RelationalSample(
        db_engine="mysql",
        db_host="my.local",
        db_user="app",
        db_password=SecretStr("s@cret"),
        db_name="main",
        db_namespace_prefix="dt_",
    )
    assert my_settings.resolved_port() == 3306
    assert (
        my_settings.dsn()
        == "mysql+aiomysql://app:s%40cret@my.local:3306/main?charset=utf8mb4"
    )
    assert my_settings.namespace_config().resolve("sample") == "dt_sample"

    single_settings = _RelationalSample(
        db_engine="mysql",
        db_host="my.local",
        db_port=3307,
        db_user="app",
        db_password=SecretStr("p"),
        db_name="only_db",
        db_namespace_mode="single_schema",
    )
    assert single_settings.resolved_port() == 3307
    assert single_settings.namespace_config().resolve("sample") == "only_db"

    with pytest.raises(ValidationError):
        _RelationalSample(
            db_engine="unsupported",
            db_host="h",
            db_user="u",
            db_password=SecretStr("p"),
            db_name="d",
        )


def test_database_exposes_dialect_and_migration_helpers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 Database 方言识别与迁移超时及离线运行器。

    Args: monkeypatch。
    """
    handle = Database(
        dsn="mysql+aiomysql://u:p@127.0.0.1:3306/db",
        schema_translate_map={"sample": "dt_sample"},
    )
    assert handle.dialect_name == "mysql"
    assert handle.dialect.capabilities.has_returning is False

    fake_conn = MagicMock()
    fake_conn.engine.url = "mysql+aiomysql://u:p@127.0.0.1:3306/db"
    set_migration_timeouts(fake_conn, lock_timeout_s=4, statement_timeout_s=30)
    assert fake_conn.execute.call_count == 2

    configured: dict[str, Any] = {}
    ran = {"count": 0}
    fake_context = MagicMock()
    fake_context.is_offline_mode.return_value = True
    fake_context.configure.side_effect = lambda **kw: configured.update(kw)
    fake_context.run_migrations.side_effect = lambda: ran.__setitem__(
        "count", ran["count"] + 1
    )
    monkeypatch.setattr("lib.db.migrations.context", fake_context)
    run_service_migrations(
        MigrationSpec(
            schema="sample",
            target_metadata=MetaData(schema="sample"),
            dsn="mysql+aiomysql://u:p@127.0.0.1:3306/db",
            namespace=NamespaceConfig(mode="multi_database", prefix="dt_"),
        )
    )
    assert configured["version_table_schema"] == "dt_sample"
    assert ran["count"] == 1
    include_fn = configured["include_object"]
    assert (
        include_fn(MagicMock(schema="other"), "t", "table", False, None)
        is False
    )
    assert (
        include_fn(MagicMock(schema="sample"), "t", "table", False, None)
        is True
    )

    fake_context.is_offline_mode.return_value = False
    fake_sync_conn = MagicMock()
    fake_sync_conn.execution_options.return_value = fake_sync_conn
    fake_async_conn = AsyncMock()
    fake_async_conn.run_sync.side_effect = lambda fn, **kw: fn(
        fake_sync_conn, **kw
    )
    fake_connect_cm = AsyncMock()
    fake_connect_cm.__aenter__.return_value = fake_async_conn
    fake_engine = MagicMock()
    fake_engine.connect.return_value = fake_connect_cm
    fake_engine.dispose = AsyncMock()
    monkeypatch.setattr(
        "lib.db.migrations.async_engine_from_config",
        lambda *_args, **_kw: fake_engine,
    )
    monkeypatch.setattr(
        "lib.db.migrations.ensure_tx_lock_table_sync", MagicMock()
    )
    monkeypatch.setattr(
        "lib.db.migrations._bootstrap_non_pg_fresh_schema",
        lambda *_a, **_kw: False,
    )
    custom_filter = MagicMock(return_value=False)
    run_service_migrations(
        MigrationSpec(
            schema="sample",
            target_metadata=MetaData(schema="sample"),
            dsn="mysql+aiomysql://u:p@127.0.0.1:3306/db",
            namespace=NamespaceConfig(mode="multi_database", prefix="dt_"),
            include_object=custom_filter,
        )
    )
    assert fake_sync_conn.execute.call_count == 1
    assert fake_sync_conn.commit.call_count == 1
    assert fake_engine.dispose.await_count == 1
    assert (
        configured["include_object"](
            MagicMock(schema="sample"), "t", "table", False, None
        )
        is False
    )
    assert custom_filter.call_count == 1
