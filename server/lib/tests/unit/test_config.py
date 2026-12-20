"""验证配置装载契约：必填校验、密钥安全、凭据转义与启动失败退出。"""

import pytest
from pydantic import SecretStr, ValidationError
from pydantic_settings import SettingsConfigDict

from lib.config import (
    AppSettings,
    ConfigError,
    PostgresSettings,
    RedisSettings,
    SqlServerSettings,
    load_settings,
    load_settings_or_exit,
)


class Sample(AppSettings, PostgresSettings, RedisSettings, SqlServerSettings):
    """组合多种连接配置组的测试设置模型。"""

    model_config = SettingsConfigDict(
        env_prefix="SAMPLE_", env_file=None, extra="ignore", frozen=True
    )

    postgres_schema: str = "sample"


def make(**overrides: object) -> Sample:
    """构建带完整默认字段及覆盖项的测试配置对象。

    Args: overrides。
    """
    base: dict[str, object] = {
        "postgres_host": "db.internal",
        "postgres_user": "svc",
        "postgres_password": SecretStr("p@ss:w/ord"),
        "postgres_db": "main",
        "redis_host": "cache.internal",
        "sqlserver_host": "source.internal",
        "sqlserver_user": "reader",
        "sqlserver_password": SecretStr("r@w:pass/word"),
        "sqlserver_database": "external",
    }
    return Sample(**{**base, **overrides})


def test_missing_required_field_is_reported_with_its_env_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证缺失必填配置项时错误信息包含对应环境变量名。

    Args: monkeypatch。
    """
    monkeypatch.delenv("SAMPLE_POSTGRES_HOST", raising=False)
    with pytest.raises(ConfigError) as caught:
        load_settings(Sample)
    assert "SAMPLE_POSTGRES_HOST" in str(caught.value)


def test_dsn_percent_encodes_credentials() -> None:
    """验证 Postgres 连接串会对口令中的特殊字符进行百分号转义。"""
    dsn = make().dsn()
    assert dsn == (
        "postgresql+asyncpg://svc:p%40ss%3Aw%2Ford@db.internal:5432/main"
    )


def test_redis_url_percent_encodes_the_password() -> None:
    """验证 Redis 连接串会对口令中的特殊字符进行百分号转义。"""
    url = make(redis_password=SecretStr("a@b")).url()
    assert url == "redis://:a%40b@cache.internal:6379/0"


def test_redis_url_without_password_has_no_credentials_section() -> None:
    """验证未配置 Redis 口令时连接串不包含凭据段。"""
    assert make().url() == "redis://cache.internal:6379/0"


def test_null_env_value_disables_an_optional_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证环境变量设为 null 字符串时可置空可选密钥字段。

    Args: monkeypatch。
    """
    monkeypatch.setenv("SAMPLE_REDIS_PASSWORD", "null")
    assert make().redis_password is None


def test_null_env_value_cannot_replace_a_required_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证环境变量设为 null 字符串时不能替代必填密钥字段。

    Args: monkeypatch。
    """
    monkeypatch.setenv("SAMPLE_POSTGRES_PASSWORD", "null")
    given = make().model_dump(exclude={"postgres_password"})
    with pytest.raises(ValidationError):
        Sample(**given)


def test_empty_env_value_keeps_its_string_semantics(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证空字符串环境变量保留空串语义而非转为空值。

    Args: monkeypatch。
    """
    monkeypatch.setenv("SAMPLE_REDIS_PASSWORD", "")
    password = make().redis_password
    assert password is not None
    assert password.get_secret_value() == ""


def test_sqlserver_dsn_percent_encodes_credentials() -> None:
    """验证 SQL Server 连接串会对口令中的特殊字符进行百分号转义。"""
    assert make().sqlserver_dsn() == (
        "mssql+pymssql://reader:r%40w%3Apass%2Fword"
        "@source.internal:1433/external"
    )


def test_loggable_targets_never_contain_credentials() -> None:
    """验证用于日志输出的目标地址不包含任何连接凭据。"""
    settings = make(redis_password=SecretStr("a@b"))
    assert "p@ss" not in settings.postgres_target()
    assert "a@b" not in settings.redis_target()
    assert "r@w" not in settings.sqlserver_target()
    assert settings.postgres_target() == "db.internal:5432/main"
    assert settings.redis_target() == "cache.internal:6379/0"
    assert settings.sqlserver_target() == "source.internal:1433/external"


def test_group_prefixed_targets_all_survive_multiple_inheritance() -> None:
    """验证多继承场景下各配置组的目标描述方法彼此独立不遮蔽。"""
    settings = make()
    assert (
        len(
            {
                settings.postgres_target(),
                settings.redis_target(),
                settings.sqlserver_target(),
            }
        )
        == 3
    )


def test_sqlserver_password_has_no_default() -> None:
    """验证 SQL Server 口令无默认值且缺失时拒绝校验通过。"""
    with pytest.raises(ValidationError):
        make(sqlserver_password=None)


def test_secret_never_appears_in_the_repr() -> None:
    """验证配置对象的文本表示不暴露明文密钥。"""
    assert "p@ss" not in repr(make())


def test_settings_object_is_frozen() -> None:
    """验证配置对象构造后不可修改字段。"""
    settings = make()
    with pytest.raises(ValidationError):
        settings.postgres_host = "other"


def test_retired_trace_sample_ratio_cannot_block_startup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证已废弃的采样率环境变量不会阻断配置装载。

    Args: monkeypatch。
    """
    monkeypatch.setenv("SAMPLE_APP_TRACE_SAMPLE_RATIO", "invalid")
    assert make().app_name == "service"


def test_an_unknown_log_level_is_rejected_at_load_time() -> None:
    """验证未知日志级别在配置装载阶段即被拒绝。"""
    with pytest.raises(ValidationError):
        make(app_log_level="verbose")


def test_log_level_accepts_every_name_logging_knows() -> None:
    """验证日志级别支持标准库日志模块识别的名称并规范化为大写。"""
    assert make(app_log_level="warn").app_log_level == "WARN"
    assert make(app_log_level="Critical").app_log_level == "CRITICAL"


def test_load_settings_or_exit_prints_and_exits_non_zero(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """验证配置非法时输出错误详情并以非零退出码终止进程。

    Args: capsys。
    """
    with pytest.raises(SystemExit) as caught:
        load_settings_or_exit(Sample)
    assert caught.value.code == 2
    assert "SAMPLE_POSTGRES_HOST" in capsys.readouterr().err


def test_load_settings_or_exit_returns_the_object_when_valid(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证配置合法时返回已解析的配置对象。

    Args: monkeypatch。
    """
    for name, value in {
        "SAMPLE_POSTGRES_HOST": "db",
        "SAMPLE_POSTGRES_USER": "u",
        "SAMPLE_POSTGRES_PASSWORD": "p",
        "SAMPLE_POSTGRES_DB": "d",
        "SAMPLE_POSTGRES_SCHEMA": "s",
        "SAMPLE_REDIS_HOST": "cache",
        "SAMPLE_SQLSERVER_HOST": "source",
        "SAMPLE_SQLSERVER_USER": "reader",
        "SAMPLE_SQLSERVER_PASSWORD": "p",
        "SAMPLE_SQLSERVER_DATABASE": "external",
    }.items():
        monkeypatch.setenv(name, value)
    assert load_settings_or_exit(Sample).postgres_host == "db"
