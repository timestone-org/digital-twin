"""验证采集服务配置的必填校验、默认值、策略约束与敏感信息脱敏契约。"""

import pytest
from pydantic import SecretStr

from collector_server.apps.collect.drivers.base import DriverConnection
from collector_server.settings import (
    API_PREFIX,
    DB_SCHEMA,
    MigrationSettings,
    Settings,
)
from lib.config import ConfigError, load_settings

REQUIRED = {  # 构造配置所需的最小必填项
    "postgres_host": "localhost",
    "postgres_user": "collector",
    "postgres_password": SecretStr("collector"),
    "postgres_db": "collector",
    "redis_host": "localhost",
}


def test_service_takes_the_port_and_schema_of_the_architecture_table(
    settings: Settings,
) -> None:
    """验证默认 HTTP 端口与数据库 schema 符合约定。

    Args: settings。
    """
    assert (settings.app_http_port, settings.postgres_schema) == (
        8007,
        "collect",
    )


def test_probe_prefix_carries_the_service_segment() -> None:
    """验证 API 前缀包含采集服务路径段。"""
    assert API_PREFIX == "/api/v1/collector"


def test_schema_constant_matches_the_settings_default(
    settings: Settings,
) -> None:
    """验证 schema 常量与配置默认值一致。

    Args: settings。
    """
    assert settings.postgres_schema == DB_SCHEMA


def test_service_key_has_no_default(monkeypatch: pytest.MonkeyPatch) -> None:
    """验证边缘服务密钥未提供默认值。

    Args: monkeypatch。
    """
    monkeypatch.delenv("COLLECT_EDGE_SERVICE_KEY", raising=False)
    monkeypatch.chdir("/")
    with pytest.raises(ValueError, match="edge_service_key"):
        Settings(**REQUIRED)


def test_a_short_service_key_is_refused() -> None:
    """验证过短的边缘服务密钥会被拒绝。"""
    with pytest.raises(ValueError, match="edge_service_key"):
        Settings(**REQUIRED, edge_service_key=SecretStr("too-short"))


def test_loading_without_configuration_fails_loudly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证缺少必需环境变量时加载配置会抛出错误。

    Args: monkeypatch。
    """
    monkeypatch.delenv("COLLECT_POSTGRES_HOST", raising=False)
    monkeypatch.setenv("COLLECT_EDGE_SERVICE_KEY", "x" * 32)
    monkeypatch.chdir("/")
    with pytest.raises(ConfigError):
        load_settings(Settings)


def test_migration_settings_do_not_need_the_service_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证迁移配置无需提供边缘服务密钥。

    Args: monkeypatch。
    """
    for name, value in {
        "COLLECT_POSTGRES_HOST": "localhost",
        "COLLECT_POSTGRES_USER": "collector",
        "COLLECT_POSTGRES_PASSWORD": "collector",
        "COLLECT_POSTGRES_DB": "collector",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("COLLECT_EDGE_SERVICE_KEY", raising=False)
    monkeypatch.chdir("/")
    assert load_settings(MigrationSettings).postgres_schema == DB_SCHEMA


def test_flush_window_has_a_floor() -> None:
    """验证快照刷新窗口存在最小下限约束。"""
    with pytest.raises(ValueError, match="flush_interval_ms"):
        Settings(
            **REQUIRED,
            edge_service_key=SecretStr("x" * 32),
            flush_interval_ms=1,
        )


def test_http_network_policy_defaults_to_disabled(settings: Settings) -> None:
    """验证 HTTP 读取网络策略默认关闭且并发默认值合法。

    Args: settings。
    """
    assert settings.http_read_enabled is False
    assert settings.http_allowed_endpoints == ""
    assert settings.http_max_concurrent_requests == 8


@pytest.mark.parametrize("limit", [0, -1, 257])
def test_http_global_concurrency_has_a_valid_range(limit: int) -> None:
    """验证 HTTP 全局并发上限越界会被拒绝。

    Args: limit。
    """
    with pytest.raises(ValueError, match="http_max_concurrent_requests"):
        Settings(
            **REQUIRED,
            edge_service_key=SecretStr("x" * 32),
            http_max_concurrent_requests=limit,
        )


@pytest.mark.parametrize(
    "origin",
    [
        "",
        "http://169.254.169.254",
        "ftp://127.0.0.1",
        "http://127.0.0.1:18080/data",
        "http://127.0.0.1:18080?site=1",
        "http://user:secret@127.0.0.1:18080",
    ],
)
def test_http_startup_rejects_missing_or_invalid_origins(origin: str) -> None:
    """验证启用 HTTP 读取时拒绝缺失或非法源地址。

    Args: origin。
    """
    with pytest.raises(ValueError, match="HTTP"):
        Settings(
            **REQUIRED,
            edge_service_key=SecretStr("x" * 32),
            http_read_enabled=True,
            http_allowed_endpoints=origin,
        )


def test_http_startup_accepts_explicit_normalized_origins() -> None:
    """验证启用 HTTP 读取时接受显式合法源地址列表。"""
    configured = Settings(
        **REQUIRED,
        edge_service_key=SecretStr("x" * 32),
        http_read_enabled=True,
        http_allowed_endpoints=(
            " http://127.0.0.1:18080 , https://api.example.test "
        ),
    )
    assert configured.http_read_enabled is True


def test_driver_connection_repr_does_not_include_credentials() -> None:
    """验证驱动连接字符串表示不泄露密码凭据。"""
    connection = DriverConnection(
        endpoint="http://127.0.0.1:18080", password="sensitive-test-credential"
    )
    assert "sensitive-test-credential" not in repr(connection)
