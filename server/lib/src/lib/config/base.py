"""提供进程与外部依赖配置基类及统一装载入口。"""

from __future__ import annotations

import logging
import socket
import sys
from collections.abc import Iterable
from typing import Literal, Self
from urllib.parse import quote

from pydantic import (
    Field,
    SecretStr,
    ValidationError,
    field_validator,
    model_validator,
)
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
)

from lib.config.legacy import (
    LegacyRelationalEnvSource,
    LegacyRelationalInitSource,
)
from lib.db.dialects import (
    DatabaseEndpoint,
    PoolProfile,
    RelationalDialectAdapter,
    get_dialect,
)
from lib.db.namespace import NamespaceConfig, NamespaceMode
from lib.db.timeseries import (
    TimeSeriesDialectAdapter,
    TimeSeriesEndpoint,
    get_timeseries_adapter,
)
from lib.db.vector import (
    MilvusConsistencyLevel,
    VectorDialectAdapter,
    VectorEndpoint,
    get_vector_adapter,
)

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
    """定义旧版 PostgreSQL 关系数据库连接配置组。"""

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


class RelationalDbSettings(EnvSettings):
    """定义支持多方言扩展的通用关系型数据库连接配置组。"""

    db_engine: str = "postgresql"
    db_driver: str | None = None
    db_host: str
    db_port: int | None = None
    db_user: str
    db_password: SecretStr
    db_name: str
    db_schema: str
    db_namespace_mode: NamespaceMode | None = None
    db_namespace_prefix: str = ""
    db_pool_size: int = 10
    db_pool_overflow: int = 5
    db_connect_timeout_s: float = 5.0
    db_statement_timeout_ms: int = 2000
    db_lock_timeout_ms: int = 3000

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        """接入旧版 postgres_* 环境变量与参数名的向后兼容回退源。

        Args: settings_cls, init_settings, env_settings, dotenv_settings,
            file_secret_settings。
        """
        return (
            LegacyRelationalInitSource(settings_cls, init_settings),
            LegacyRelationalEnvSource(settings_cls, env_settings),
            LegacyRelationalEnvSource(settings_cls, dotenv_settings),
            file_secret_settings,
        )

    @field_validator("db_engine")
    @classmethod
    def _known_db_engine(cls, value: str) -> str:
        """校验所选关系型数据库方言已在注册表中登记。

        Args: value。
        """
        return get_dialect(value).name

    def db_adapter(self) -> RelationalDialectAdapter:
        """返回当前关系型数据库配置对应的方言适配器。"""
        return get_dialect(self.db_engine)

    def resolved_port(self) -> int:
        """返回显式配置端口或当前方言默认端口。"""
        if self.db_port is not None:
            return self.db_port
        return self.db_adapter().default_port

    def namespace_config(self) -> NamespaceConfig:
        """构造当前连接对应的逻辑模式到物理命名空间映射配置。"""
        adapter = self.db_adapter()
        mode = (
            self.db_namespace_mode
            or adapter.capabilities.default_namespace_mode
        )
        target = self.db_name if mode == "single_schema" else None
        return NamespaceConfig(
            mode=mode,
            prefix=self.db_namespace_prefix,
            target_namespace=target,
        )

    def db_schema_translate_map(self, schemas: Iterable[str]) -> dict[str, str]:
        """为指定逻辑模式集合生成物理命名空间翻译表。

        Args: schemas。
        """
        return self.namespace_config().translate_map(schemas)

    def db_pool_profile(self) -> PoolProfile:
        """返回关系数据库连接池容量与超时配置。"""
        return PoolProfile(
            pool_size=self.db_pool_size,
            max_overflow=self.db_pool_overflow,
            connect_timeout_s=self.db_connect_timeout_s,
            statement_timeout_ms=self.db_statement_timeout_ms,
            lock_timeout_ms=self.db_lock_timeout_ms,
        )

    def dsn(self) -> str:
        """按所选方言适配器生成含凭据的异步数据库连接串。"""
        return self.db_adapter().build_async_url(
            DatabaseEndpoint(
                host=self.db_host,
                port=self.resolved_port(),
                user=self.db_user,
                password=self.db_password.get_secret_value(),
                database=self.db_name,
                driver=self.db_driver,
            )
        )

    def db_target(self) -> str:
        """返回不含凭据的数据库连接目标描述。"""
        return (
            f"{self.db_engine}://{self.db_host}:{self.resolved_port()}"
            f"/{self.db_name}"
        )

    @property
    def postgres_host(self) -> str:
        """兼容读取关系库主机名。"""
        return self.db_host

    @property
    def postgres_port(self) -> int:
        """兼容读取关系库解析后端口号。"""
        return self.resolved_port()

    @property
    def postgres_user(self) -> str:
        """兼容读取关系库用户名。"""
        return self.db_user

    @property
    def postgres_password(self) -> SecretStr:
        """兼容读取关系库口令。"""
        return self.db_password

    @property
    def postgres_db(self) -> str:
        """兼容读取关系库名。"""
        return self.db_name

    @property
    def postgres_schema(self) -> str:
        """兼容读取关系库默认逻辑模式名。"""
        return self.db_schema

    @property
    def postgres_pool_size(self) -> int:
        """兼容读取关系库连接池大小。"""
        return self.db_pool_size

    @property
    def postgres_pool_overflow(self) -> int:
        """兼容读取关系库连接池溢出上限。"""
        return self.db_pool_overflow

    @property
    def postgres_connect_timeout_s(self) -> float:
        """兼容读取关系库建连超时秒数。"""
        return self.db_connect_timeout_s

    @property
    def postgres_statement_timeout_ms(self) -> int:
        """兼容读取关系库语句超时毫秒数。"""
        return self.db_statement_timeout_ms

    @property
    def postgres_lock_timeout_ms(self) -> int:
        """兼容读取关系库锁等待超时毫秒数。"""
        return self.db_lock_timeout_ms

    def postgres_target(self) -> str:
        """兼容返回不含凭据的关系库连接目标描述。"""
        return self.db_target()


def _validate_optional_tier_endpoint(
    owner: object,
    *,
    tier_label: str,
    engine: str,
    colocated_engine: str,
    endpoint_fields: tuple[object, ...],
) -> None:
    """校验可选独立数据库层的配置完整性与非 PostgreSQL 强制独立约束。

    Args: owner, tier_label, engine, colocated_engine, endpoint_fields。
    """
    provided_count = sum(item is not None for item in endpoint_fields)
    if 0 < provided_count < len(endpoint_fields):
        raise ValueError(
            f"{tier_label}独立配置不完整："
            "host / user / password / db 必须同时提供"
        )
    if provided_count == len(endpoint_fields):
        return
    if engine != colocated_engine:
        raise ValueError(
            f"{tier_label}引擎为 {engine} 时必须显式配置独立连接参数"
        )
    if not isinstance(owner, RelationalDbSettings):
        raise ValueError(f"{tier_label}未绑定关系数据库时必须显式配置连接参数")
    if owner.db_engine != "postgresql":
        raise ValueError(
            f"关系数据库为 {owner.db_engine} 时无法复用为{tier_label}，"
            f"必须显式配置独立的{tier_label}连接参数"
        )


class TimeSeriesDbSettings(EnvSettings):
    """定义支持多引擎扩展的独立时序数据库连接配置组。"""

    timeseries_engine: str = "timescaledb"
    timeseries_driver: str | None = None
    timeseries_host: str | None = None
    timeseries_port: int | None = None
    timeseries_user: str | None = None
    timeseries_password: SecretStr | None = None
    timeseries_db: str | None = None
    timeseries_schema: str
    timeseries_pool_size: int = 10
    timeseries_pool_overflow: int = 5
    timeseries_connect_timeout_s: float = 5.0
    timeseries_statement_timeout_ms: int = 15000
    timeseries_lock_timeout_ms: int = 3000

    @field_validator("timeseries_engine")
    @classmethod
    def _known_timeseries_engine(cls, value: str) -> str:
        """校验所选时序数据库引擎已在注册表中登记。

        Args: value。
        """
        return get_timeseries_adapter(value).name

    @model_validator(mode="after")
    def _validate_timeseries_endpoint(self) -> Self:
        """校验独立时序库连接完整性与跨引擎隔离约束。"""
        _validate_optional_tier_endpoint(
            self,
            tier_label="时序数据库",
            engine=self.timeseries_engine,
            colocated_engine="timescaledb",
            endpoint_fields=(
                self.timeseries_host,
                self.timeseries_user,
                self.timeseries_password,
                self.timeseries_db,
            ),
        )
        return self

    def timeseries_adapter(self) -> TimeSeriesDialectAdapter:
        """返回当前时序数据库配置对应的引擎适配器。"""
        return get_timeseries_adapter(self.timeseries_engine)

    def has_dedicated_timeseries_db(self) -> bool:
        """判断是否配置了独立于关系库的专用时序数据库连接。"""
        return self.timeseries_host is not None

    def resolved_timeseries_port(self) -> int:
        """返回显式配置端口、引擎默认端口或同库复用时的关系库端口。"""
        if self.timeseries_port is not None:
            return self.timeseries_port
        if not self.has_dedicated_timeseries_db() and isinstance(
            self, RelationalDbSettings
        ):
            return self.resolved_port()
        return self.timeseries_adapter().default_port

    def timeseries_pool_profile(
        self,
        *,
        pool_size: int | None = None,
        statement_timeout_ms: int | None = None,
    ) -> PoolProfile:
        """返回时序数据库连接池容量与超时配置。

        Args: pool_size, statement_timeout_ms。
        """
        return PoolProfile(
            pool_size=(
                self.timeseries_pool_size if pool_size is None else pool_size
            ),
            max_overflow=self.timeseries_pool_overflow,
            connect_timeout_s=self.timeseries_connect_timeout_s,
            statement_timeout_ms=(
                self.timeseries_statement_timeout_ms
                if statement_timeout_ms is None
                else statement_timeout_ms
            ),
            lock_timeout_ms=self.timeseries_lock_timeout_ms,
        )

    def timeseries_endpoint(self) -> TimeSeriesEndpoint | None:
        """构造独立时序数据库连接端点，未启用独立时序库时返回空值。"""
        if (
            self.timeseries_host is None
            or self.timeseries_user is None
            or self.timeseries_password is None
            or self.timeseries_db is None
        ):
            return None
        return TimeSeriesEndpoint(
            host=self.timeseries_host,
            port=self.resolved_timeseries_port(),
            user=self.timeseries_user,
            password=self.timeseries_password.get_secret_value(),
            database=self.timeseries_db,
            driver=self.timeseries_driver,
        )

    def timeseries_dsn(self) -> str:
        """生成含凭据的时序数据库异步连接串。"""
        if not self.has_dedicated_timeseries_db() and isinstance(
            self, RelationalDbSettings
        ):
            return self.dsn()
        endpoint = self.timeseries_endpoint()
        if endpoint is None:
            raise ConfigError("独立时序数据库连接参数缺失")
        return self.timeseries_adapter().build_async_url(endpoint)

    def timeseries_target(self) -> str:
        """返回不含凭据的时序数据库连接目标描述。"""
        if not self.has_dedicated_timeseries_db() and isinstance(
            self, RelationalDbSettings
        ):
            host = self.db_host
            database = self.db_name
        else:
            host = self.timeseries_host or ""
            database = self.timeseries_db or ""
        return (
            f"{self.timeseries_engine}://{host}"
            f":{self.resolved_timeseries_port()}/{database}"
        )


class VectorDbSettings(EnvSettings):
    """定义支持多引擎扩展的独立向量数据库连接配置组。"""

    vector_engine: str = "pgvector"
    vector_driver: str | None = None
    vector_host: str | None = None
    vector_port: int | None = None
    vector_user: str | None = None
    vector_password: SecretStr | None = None
    vector_db: str | None = None
    vector_schema: str
    vector_pool_size: int = 10
    vector_pool_overflow: int = 5
    vector_connect_timeout_s: float = 5.0
    vector_statement_timeout_ms: int = 5000
    vector_lock_timeout_ms: int = 3000
    vector_search_consistency: MilvusConsistencyLevel = "Bounded"

    @field_validator("vector_engine")
    @classmethod
    def _known_vector_engine(cls, value: str) -> str:
        """校验所选向量数据库引擎已在注册表中登记。

        Args: value。
        """
        return get_vector_adapter(value).name

    def _requires_vector_store(self) -> bool:
        """指示当前配置是否强制要求可用的向量存储连接。"""
        return True

    @model_validator(mode="after")
    def _validate_vector_endpoint(self) -> Self:
        """校验独立向量库连接完整性与跨引擎隔离约束。"""
        fields = (
            self.vector_host,
            self.vector_user,
            self.vector_password,
            self.vector_db,
        )
        if not self._requires_vector_store() and all(
            item is None for item in fields
        ):
            return self
        _validate_optional_tier_endpoint(
            self,
            tier_label="向量数据库",
            engine=self.vector_engine,
            colocated_engine="pgvector",
            endpoint_fields=fields,
        )
        return self

    def vector_adapter(self) -> VectorDialectAdapter:
        """返回当前向量数据库配置对应的引擎适配器。"""
        return get_vector_adapter(self.vector_engine)

    def has_dedicated_vector_db(self) -> bool:
        """判断是否配置了独立于关系库的专用向量数据库连接。"""
        return self.vector_host is not None

    def resolved_vector_port(self) -> int:
        """返回显式配置端口、引擎默认端口或同库复用时的关系库端口。"""
        if self.vector_port is not None:
            return self.vector_port
        if not self.has_dedicated_vector_db() and isinstance(
            self, RelationalDbSettings
        ):
            return self.resolved_port()
        return self.vector_adapter().default_port

    def vector_pool_profile(self) -> PoolProfile:
        """返回向量数据库连接池容量与超时配置。"""
        return PoolProfile(
            pool_size=self.vector_pool_size,
            max_overflow=self.vector_pool_overflow,
            connect_timeout_s=self.vector_connect_timeout_s,
            statement_timeout_ms=self.vector_statement_timeout_ms,
            lock_timeout_ms=self.vector_lock_timeout_ms,
        )

    def vector_dsn(self) -> str:
        """生成含凭据的向量数据库异步连接串。"""
        if not self.has_dedicated_vector_db() and isinstance(
            self, RelationalDbSettings
        ):
            return self.dsn()
        if (
            self.vector_host is None
            or self.vector_user is None
            or self.vector_password is None
            or self.vector_db is None
        ):
            raise ConfigError("独立向量数据库连接参数缺失")
        return self.vector_adapter().build_async_url(
            VectorEndpoint(
                host=self.vector_host,
                port=self.resolved_vector_port(),
                user=self.vector_user,
                password=self.vector_password.get_secret_value(),
                database=self.vector_db,
                driver=self.vector_driver,
            )
        )

    def vector_target(self) -> str:
        """返回不含凭据的向量数据库连接目标描述。"""
        if not self.has_dedicated_vector_db() and isinstance(
            self, RelationalDbSettings
        ):
            host = self.db_host
            database = self.db_name
        else:
            host = self.vector_host or ""
            database = self.vector_db or ""
        return (
            f"{self.vector_engine}://{host}"
            f":{self.resolved_vector_port()}/{database}"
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
