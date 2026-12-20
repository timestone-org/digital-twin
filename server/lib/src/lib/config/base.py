"""提供进程与外部依赖配置基类及统一装载入口。"""

import logging
import socket
import sys
from typing import Literal
from urllib.parse import quote

from pydantic import Field, SecretStr, ValidationError, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

LogFormat = Literal["json", "text"]


class ConfigError(RuntimeError):
    """表示配置校验失败并携带可读的逐项错误说明。"""


def _default_instance() -> str:
    """返回当前进程默认的实例标识。"""
    return socket.gethostname()


class EnvSettings(BaseSettings):
    """定义环境变量解析的基础配置行为。"""

    model_config = SettingsConfigDict(env_parse_none_str="null")


class AppSettings(EnvSettings):
    """定义跨服务通用的进程级配置项。"""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    app_name: str = "service"
    app_role: str = "api"
    app_instance: str = Field(default_factory=_default_instance)
    app_log_level: str = "INFO"
    app_log_format: LogFormat = "json"
    app_http_host: str = "0.0.0.0"  # noqa: S104
    app_http_port: int = 8000
    app_drain_timeout_s: float = 20.0  # 关停时等待在途工作的上限秒数

    @field_validator("app_log_level", mode="before")
    @classmethod
    def _known_log_level(cls, value: object) -> object:
        """规范化日志级别名称并校验其受支持。

        Args: value。
        """
        if not isinstance(value, str):
            return value
        level = value.upper()
        if level not in logging.getLevelNamesMapping():
            raise ValueError(f"不认识的日志级别：{value}")
        return level


class HttpAppSettings(AppSettings):
    """定义接入 HTTP 服务摘流流程的扩展配置项。"""

    app_readiness_withdraw_s: float = Field(  # 摘除就绪与停止监听的间隔秒数
        default=2.0, gt=0, allow_inf_nan=False
    )


class PostgresSettings(EnvSettings):
    """定义关系数据库连接配置组。"""

    postgres_host: str
    postgres_port: int = 5432
    postgres_user: str
    postgres_password: SecretStr
    postgres_db: str
    postgres_schema: str
    postgres_pool_size: int = 10
    postgres_pool_overflow: int = 5
    postgres_connect_timeout_s: float = 5.0
    postgres_statement_timeout_ms: int = 2000  # 语句超时毫秒数
    postgres_lock_timeout_ms: int = 3000

    def dsn(self) -> str:
        """生成含凭据的关系数据库连接串。"""
        user = quote(self.postgres_user, safe="")
        password = quote(self.postgres_password.get_secret_value(), safe="")
        return (
            f"postgresql+asyncpg://{user}:{password}"
            f"@{self.postgres_host}:{self.postgres_port}"
            f"/{self.postgres_db}"
        )

    def postgres_target(self) -> str:
        """返回不含凭据的关系数据库连接目标描述。"""
        return (
            f"{self.postgres_host}:{self.postgres_port}" f"/{self.postgres_db}"
        )


class SqlServerSettings(EnvSettings):
    """定义只读 SQL Server 连接配置组。"""

    sqlserver_host: str
    sqlserver_port: int = 1433
    sqlserver_user: str
    sqlserver_password: SecretStr
    sqlserver_database: str
    sqlserver_login_timeout_s: float = 5.0
    sqlserver_query_timeout_s: float = 15.0  # 查询超时秒数
    sqlserver_pool_size: int = 5
    sqlserver_pool_recycle_s: int = 3600
    sqlserver_charset: str = "UTF-8"  # 客户端字符集

    def sqlserver_dsn(self) -> str:
        """生成含凭据的 SQL Server 连接串。"""
        user = quote(self.sqlserver_user, safe="")
        password = quote(self.sqlserver_password.get_secret_value(), safe="")
        return (
            f"mssql+pymssql://{user}:{password}"
            f"@{self.sqlserver_host}:{self.sqlserver_port}"
            f"/{self.sqlserver_database}"
        )

    def sqlserver_target(self) -> str:
        """返回不含凭据的 SQL Server 连接目标描述。"""
        return (
            f"{self.sqlserver_host}:{self.sqlserver_port}"
            f"/{self.sqlserver_database}"
        )


class RedisSettings(EnvSettings):
    """定义缓存连接配置组。"""

    redis_host: str
    redis_port: int = 6379
    redis_password: SecretStr | None = None
    redis_db: int = 0
    redis_timeout_s: float = 1.0

    def url(self) -> str:
        """生成含凭据的缓存连接串。"""
        secret = self.redis_password
        credentials = (
            f":{quote(secret.get_secret_value(), safe='')}@" if secret else ""
        )
        return (
            f"redis://{credentials}{self.redis_host}:{self.redis_port}"
            f"/{self.redis_db}"
        )

    def redis_target(self) -> str:
        """返回不含凭据的缓存连接目标描述。"""
        return f"{self.redis_host}:{self.redis_port}/{self.redis_db}"


def _describe(error: ValidationError, prefix: str) -> str:
    """将配置校验错误格式化为逐项说明文本。

    Args: error, prefix。
    """
    lines = ["配置错误："]
    for item in error.errors():
        location = ".".join(str(part) for part in item["loc"])
        name = f"{prefix}{location}".upper()
        lines.append(f"  {name}: {item['msg']}")
    return "\n".join(lines)


def load_settings[SettingsT: BaseSettings](
    factory: type[SettingsT],
) -> SettingsT:
    """按给定配置类构造并校验配置对象。

    Args: factory（配置类）。
    """
    try:
        return factory()
    except ValidationError as error:
        prefix = str(factory.model_config.get("env_prefix") or "")
        raise ConfigError(_describe(error, prefix)) from error


def load_settings_or_exit[SettingsT: BaseSettings](
    factory: type[SettingsT],
) -> SettingsT:
    """装载配置并在校验失败时输出说明后退出进程。

    Args: factory。
    """
    try:
        return load_settings(factory)
    except ConfigError as error:
        sys.stderr.write(f"{error}\n")
        raise SystemExit(2) from error
