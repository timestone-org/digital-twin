"""realtime-hub 服务配置定义。"""

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import SettingsConfigDict

from lib.config import HttpAppSettings, RedisSettings, RelationalDbSettings

SERVICE_NAME = "realtime-hub"  # 服务名称
API_PREFIX = "/api/v1/realtime"  # 对外路由前缀
INTERNAL_PREFIX = "/internal/v1"  # 内部路由前缀
DB_SCHEMA = "realtime"  # 数据库 schema 名称

PAYLOAD_ITEM_CEILING = 5000  # 单条推送条目上限最大值
PUBLIC_TTL_FLOOR_S = 60  # 匿名连接存活时长下限
_MIN_JWT_SECRET_BYTES = 32  # JWT 密钥最小字节长度
# 禁用旧密钥的占位取值集合
_DISABLED_SECRET_SENTINELS = frozenset({"", "null", "none", "false", "off"})


class MigrationSettings(RelationalDbSettings):
    """数据库迁移所需的最小配置。"""

    model_config = SettingsConfigDict(
        env_prefix="REALTIME_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    db_schema: str = DB_SCHEMA


class Settings(HttpAppSettings, RelationalDbSettings, RedisSettings):
    """realtime-hub 进程运行配置。"""

    model_config = SettingsConfigDict(
        env_prefix="REALTIME_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    app_name: str = SERVICE_NAME
    app_http_port: int = 8000
    db_schema: str = DB_SCHEMA

    edge_signing_secret: SecretStr = Field(min_length=32)
    edge_service_key: SecretStr = Field(min_length=32)

    jwt_secret: SecretStr = Field(min_length=32)
    jwt_previous_secret: SecretStr | None = None
    jwt_issuer: str = "auth-server"

    @field_validator("jwt_previous_secret", mode="before")
    @classmethod
    def _validate_previous_secret(cls, value: object) -> object:
        """规范化并校验轮换期旧 JWT 密钥。

        Args: value。
        """
        if value is None:
            return None
        raw = (
            value.get_secret_value() if isinstance(value, SecretStr) else value
        )
        if isinstance(raw, str):
            if raw.strip().lower() in _DISABLED_SECRET_SENTINELS:
                return None
            if len(raw) < _MIN_JWT_SECRET_BYTES:
                raise ValueError(
                    f"旧 JWT 密钥长度不得少于 {_MIN_JWT_SECRET_BYTES} 字节"
                )
        return value

    auth_base_url: str = "http://auth-server:8004"
    auth_timeout_s: float = Field(default=2.0, gt=0)

    max_payload_items: int = Field(default=500, ge=1, le=PAYLOAD_ITEM_CEILING)
    fanout_channel: str = "realtime.fanout"

    public_grant_ttl_s: int = Field(default=3600, ge=PUBLIC_TTL_FLOOR_S)
    public_recheck_interval_s: float = Field(default=15.0, gt=0)
    public_max_connections: int = Field(default=500, ge=1)
    public_max_connections_per_ticket: int = Field(default=50, ge=1)

    def verification_keys(self) -> tuple[str, ...]:
        """返回用于验签的密钥序列。"""
        keys = [self.jwt_secret.get_secret_value()]
        if self.jwt_previous_secret is not None:
            keys.append(self.jwt_previous_secret.get_secret_value())
        return tuple(keys)
