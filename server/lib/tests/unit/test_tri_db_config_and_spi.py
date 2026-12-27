"""验证三库独立配置、旧版兼容回退与时序/向量引擎注册表契约。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr, ValidationError
from pydantic_settings import SettingsConfigDict

from lib.config import (
    AppSettings,
    RelationalDbSettings,
    TimeSeriesDbSettings,
    VectorDbSettings,
)
from lib.db import (
    MILVUS_CAPABILITIES,
    PGVECTOR_CAPABILITIES,
    TDENGINE_CAPABILITIES,
    TIMESCALEDB_CAPABILITIES,
    TimeSeriesDialectAdapter,
    TimeSeriesEndpoint,
    UnsupportedTimeSeriesEngine,
    UnsupportedVectorEngine,
    VectorDialectAdapter,
    VectorEndpoint,
    get_timeseries_adapter,
    get_vector_adapter,
)


class _TriDbSample(
    AppSettings,
    RelationalDbSettings,
    TimeSeriesDbSettings,
    VectorDbSettings,
):
    """组合关系库、时序库与向量库配置的测试设置模型。"""

    model_config = SettingsConfigDict(
        env_prefix="TRIDB_",
        env_file=None,
        extra="ignore",
        frozen=True,
    )

    db_schema: str = "app"
    timeseries_schema: str = "app"
    vector_schema: str = "app"


class _StandaloneTimeSeriesSample(AppSettings, TimeSeriesDbSettings):
    """仅声明时序库配置的独立测试设置模型。"""

    model_config = SettingsConfigDict(
        env_prefix="TSONLY_",
        env_file=None,
        extra="ignore",
        frozen=True,
    )

    timeseries_schema: str = "ts"


class _StandaloneVectorSample(AppSettings, VectorDbSettings):
    """仅声明向量库配置的独立测试设置模型。"""

    model_config = SettingsConfigDict(
        env_prefix="VECONLY_",
        env_file=None,
        extra="ignore",
        frozen=True,
    )

    vector_schema: str = "vec"


def test_timeseries_registry_builtin_and_rejection() -> None:
    """验证时序引擎注册表的内置适配器、能力声明与未知引擎拒绝。"""
    adapter = get_timeseries_adapter("timescaledb")
    assert isinstance(adapter, TimeSeriesDialectAdapter)
    assert adapter.capabilities == TIMESCALEDB_CAPABILITIES
    assert adapter.capabilities.max_batch_rows == 10_000
    assert adapter.has_sqlalchemy_engine is True
    assert adapter.default_port == 5432
    url = adapter.build_async_url(
        TimeSeriesEndpoint(
            host="ts.internal",
            port=5432,
            user="ts_user",
            password="p@s/s",
            database="metrics",
        )
    )
    assert (
        url == "postgresql+asyncpg://ts_user:p%40s%2Fs@ts.internal:5432/metrics"
    )

    tdengine = get_timeseries_adapter("tdengine")
    assert tdengine.default_port == 6041
    assert tdengine.capabilities == TDENGINE_CAPABILITIES
    assert tdengine.has_sqlalchemy_engine is False

    with pytest.raises(UnsupportedTimeSeriesEngine):
        get_timeseries_adapter("unknown_ts")


def test_vector_registry_builtin_and_rejection() -> None:
    """验证向量引擎注册表的内置适配器、能力声明与未知引擎拒绝。"""
    adapter = get_vector_adapter("pgvector")
    assert isinstance(adapter, VectorDialectAdapter)
    assert adapter.capabilities == PGVECTOR_CAPABILITIES
    assert adapter.capabilities.max_dimensions == 2000
    assert adapter.has_sqlalchemy_engine is True
    assert adapter.default_port == 5432
    url = adapter.build_async_url(
        VectorEndpoint(
            host="vec.internal",
            port=5432,
            user="vec_user",
            password="k:y@1",
            database="embeddings",
        )
    )
    assert (
        url
        == "postgresql+asyncpg://vec_user:k%3Ay%401@vec.internal:5432/embeddings"
    )

    milvus = get_vector_adapter("milvus")
    assert milvus.default_port == 19530
    assert milvus.capabilities == MILVUS_CAPABILITIES
    assert milvus.has_sqlalchemy_engine is False

    with pytest.raises(UnsupportedVectorEngine):
        get_vector_adapter("unknown_vec")


def test_tri_db_colocated_pg_mode_reuses_relational_endpoint() -> None:
    """验证 PostgreSQL 关系库在未配置独立库时自动复用时序库与向量库。"""
    settings = _TriDbSample(
        db_host="pg.internal",
        db_user="app",
        db_password=SecretStr("secret"),
        db_name="main",
    )
    assert settings.db_engine == "postgresql"
    assert settings.resolved_port() == 5432
    assert settings.has_dedicated_timeseries_db() is False
    assert settings.timeseries_endpoint() is None
    assert settings.has_dedicated_vector_db() is False
    assert settings.vector_endpoint() is None
    assert settings.timeseries_dsn() == settings.dsn()
    assert settings.vector_dsn() == settings.dsn()
    assert settings.timeseries_target() == "timescaledb://pg.internal:5432/main"
    assert settings.vector_target() == "pgvector://pg.internal:5432/main"
    assert settings.db_host == "pg.internal"
    assert settings.resolved_port() == 5432
    assert settings.db_user == "app"
    assert settings.db_password.get_secret_value() == "secret"
    assert settings.db_name == "main"
    assert settings.db_schema == "app"
    assert settings.db_pool_size == 10
    assert settings.db_pool_overflow == 5
    assert settings.db_connect_timeout_s == 5.0
    assert settings.db_statement_timeout_ms == 2000
    assert settings.db_lock_timeout_ms == 3000
    assert settings.db_target() == "postgresql://pg.internal:5432/main"


def test_tri_db_fully_separated_mysql_timescale_pgvector() -> None:
    """验证关系库 MySQL 与独立时序库、独立向量库可完全分离装配。"""
    settings = _TriDbSample(
        db_engine="mysql",
        db_host="mysql.internal",
        db_user="rel_user",
        db_password=SecretStr("rel_pass"),
        db_name="rel_db",
        db_namespace_mode="multi_database",
        db_namespace_prefix="dt_",
        timeseries_host="ts.internal",
        timeseries_port=15432,
        timeseries_user="ts_user",
        timeseries_password=SecretStr("ts_pass"),
        timeseries_db="ts_db",
        vector_host="vec.internal",
        vector_port=25432,
        vector_user="vec_user",
        vector_password=SecretStr("vec_pass"),
        vector_db="vec_db",
    )
    assert settings.resolved_port() == 3306
    assert settings.dsn().startswith(
        "mysql+aiomysql://rel_user:rel_pass@mysql.internal:3306/rel_db"
    )
    assert settings.db_schema_translate_map(("app", "platform")) == {
        "app": "dt_app",
        "platform": "dt_platform",
    }
    assert settings.has_dedicated_timeseries_db() is True
    endpoint = settings.timeseries_endpoint()
    assert endpoint is not None
    assert endpoint.host == "ts.internal"
    assert endpoint.port == 15432
    assert endpoint.database == "ts_db"
    assert settings.has_dedicated_vector_db() is True
    vec_endpoint = settings.vector_endpoint()
    assert vec_endpoint is not None
    assert vec_endpoint.host == "vec.internal"
    assert vec_endpoint.port == 25432
    assert vec_endpoint.database == "vec_db"
    assert (
        settings.timeseries_dsn()
        == "postgresql+asyncpg://ts_user:ts_pass@ts.internal:15432/ts_db"
    )
    assert (
        settings.vector_dsn()
        == "postgresql+asyncpg://vec_user:vec_pass@vec.internal:25432/vec_db"
    )
    assert "ts_pass" not in settings.timeseries_target()
    assert "vec_pass" not in settings.vector_target()
    assert settings.db_pool_profile().pool_size == 10
    assert settings.timeseries_pool_profile(pool_size=4).pool_size == 4
    assert settings.vector_pool_profile().statement_timeout_ms == 5000


def test_mysql_without_dedicated_timeseries_or_vector_fails_closed() -> None:
    """验证切换非 PostgreSQL 关系库且未配独立时序或向量库时启动即拒绝。"""
    with pytest.raises(ValidationError, match="时序数据库"):
        _TriDbSample(
            db_engine="mysql",
            db_host="mysql.internal",
            db_user="rel",
            db_password=SecretStr("p"),
            db_name="rel_db",
            vector_host="vec.internal",
            vector_user="v",
            vector_password=SecretStr("p"),
            vector_db="v_db",
        )
    with pytest.raises(ValidationError, match="向量数据库"):
        _TriDbSample(
            db_engine="mysql",
            db_host="mysql.internal",
            db_user="rel",
            db_password=SecretStr("p"),
            db_name="rel_db",
            timeseries_host="ts.internal",
            timeseries_user="t",
            timeseries_password=SecretStr("p"),
            timeseries_db="ts_db",
        )


def test_partial_or_standalone_tier_config_fails_closed() -> None:
    """验证独立库配置缺失任一必填项或无宿主关系库时校验失败。"""
    with pytest.raises(ValidationError, match="独立配置不完整"):
        _TriDbSample(
            db_host="pg.internal",
            db_user="u",
            db_password=SecretStr("p"),
            db_name="d",
            timeseries_host="ts.internal",
        )
    with pytest.raises(ValidationError, match="独立配置不完整"):
        _TriDbSample(
            db_host="pg.internal",
            db_user="u",
            db_password=SecretStr("p"),
            db_name="d",
            vector_host="vec.internal",
        )
    with pytest.raises(ValidationError, match="未绑定关系数据库"):
        _StandaloneTimeSeriesSample()
    with pytest.raises(ValidationError, match="未绑定关系数据库"):
        _StandaloneVectorSample()


def test_legacy_postgres_env_and_kwargs_compatibility(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """验证旧版 POSTGRES_* 环境变量、dotenv 与关键字参数完全向后兼容。

    Args: monkeypatch, tmp_path。
    """
    monkeypatch.setenv("TRIDB_POSTGRES_HOST", "legacy-pg")
    monkeypatch.setenv("TRIDB_POSTGRES_PORT", "5439")
    monkeypatch.setenv("TRIDB_POSTGRES_USER", "legacy_u")
    monkeypatch.setenv("TRIDB_POSTGRES_PASSWORD", "legacy_p")
    monkeypatch.setenv("TRIDB_POSTGRES_DB", "legacy_d")
    monkeypatch.setenv("TRIDB_POSTGRES_POOL_SIZE", "17")
    loaded = _TriDbSample()
    assert loaded.db_host == "legacy-pg"
    assert loaded.resolved_port() == 5439
    assert loaded.db_user == "legacy_u"
    assert loaded.db_name == "legacy_d"
    assert loaded.db_pool_size == 17

    monkeypatch.setenv("TRIDB_DB_ENGINE", "mysql")
    monkeypatch.setenv("TRIDB_DB_HOST", "new-mysql")
    monkeypatch.setenv("TRIDB_TIMESERIES_HOST", "ts.internal")
    monkeypatch.setenv("TRIDB_TIMESERIES_USER", "ts")
    monkeypatch.setenv("TRIDB_TIMESERIES_PASSWORD", "ts_p")
    monkeypatch.setenv("TRIDB_TIMESERIES_DB", "ts_d")
    monkeypatch.setenv("TRIDB_VECTOR_HOST", "vec.internal")
    monkeypatch.setenv("TRIDB_VECTOR_USER", "vec")
    monkeypatch.setenv("TRIDB_VECTOR_PASSWORD", "vec_p")
    monkeypatch.setenv("TRIDB_VECTOR_DB", "vec_d")
    upgraded = _TriDbSample()
    assert upgraded.db_host == "new-mysql"
    assert upgraded.resolved_port() == 3306

    env_file = tmp_path / "legacy.env"
    env_file.write_text(
        "\n".join(
            [
                "TRIDB_POSTGRES_HOST=dotenv-pg",
                "TRIDB_POSTGRES_USER=dotenv_u",
                "TRIDB_POSTGRES_PASSWORD=dotenv_p",
                "TRIDB_POSTGRES_DB=dotenv_d",
            ]
        ),
        encoding="utf-8",
    )
    monkeypatch.delenv("TRIDB_POSTGRES_HOST")
    monkeypatch.delenv("TRIDB_POSTGRES_PORT")
    monkeypatch.delenv("TRIDB_POSTGRES_USER")
    monkeypatch.delenv("TRIDB_POSTGRES_PASSWORD")
    monkeypatch.delenv("TRIDB_POSTGRES_DB")
    monkeypatch.delenv("TRIDB_DB_ENGINE")
    monkeypatch.delenv("TRIDB_DB_HOST")
    from_dotenv = _TriDbSample(_env_file=env_file)
    assert from_dotenv.db_host == "dotenv-pg"

    legacy_kwargs: dict[str, Any] = {
        "postgres_host": "kw-pg",
        "postgres_user": "kw_u",
        "postgres_password": SecretStr("kw_p"),
        "postgres_db": "kw_d",
    }
    from_kwargs = _TriDbSample(**legacy_kwargs)
    assert from_kwargs.db_host == "kw-pg"
    assert from_kwargs.db_name == "kw_d"


def test_tri_db_mysql_tdengine_milvus_separation_and_fail_closed() -> None:
    """验证 MySQL + TDengine + Milvus 全去 PG 独立配置与缺失参数失败关闭。"""
    settings = _TriDbSample(
        db_engine="mysql",
        db_host="mysql.internal",
        db_user="rel_user",
        db_password=SecretStr("rel_pass"),
        db_name="rel_db",
        timeseries_engine="tdengine",
        timeseries_host="td.internal",
        timeseries_user="root",
        timeseries_password=SecretStr("td_pass"),
        timeseries_db="ts_db",
        vector_engine="milvus",
        vector_host="milvus.internal",
        vector_user="root",
        vector_password=SecretStr("mv_pass"),
        vector_db="vec_db",
    )
    assert settings.resolved_vector_port() == 19530
    assert settings.vector_search_consistency == "Bounded"
    assert (
        settings.vector_dsn()
        == "milvus+http://root:mv_pass@milvus.internal:19530/vec_db"
    )
    assert settings.vector_target() == "milvus://milvus.internal:19530/vec_db"
    assert "mv_pass" not in settings.vector_target()

    strong_settings = _TriDbSample(
        db_host="pg.internal",
        db_user="u",
        db_password=SecretStr("p"),
        db_name="d",
        vector_engine="milvus",
        vector_host="milvus.internal",
        vector_user="root",
        vector_password=SecretStr("mv_pass"),
        vector_db="vec_db",
        vector_search_consistency="Strong",
    )
    assert strong_settings.vector_search_consistency == "Strong"

    with pytest.raises(ValidationError, match="vector_search_consistency"):
        _TriDbSample(
            db_host="pg.internal",
            db_user="u",
            db_password=SecretStr("p"),
            db_name="d",
            vector_search_consistency="Invalid",  # type: ignore[arg-type]  # 测试非法一致性级别被拒绝
        )

    with pytest.raises(ValidationError, match="显式配置独立连接参数"):
        _TriDbSample(
            db_host="pg.internal",
            db_user="u",
            db_password=SecretStr("p"),
            db_name="d",
            vector_engine="milvus",
        )
