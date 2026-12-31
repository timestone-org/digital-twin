"""定义 auth-server 运行配置项，环境变量以 `AUTH_` 为前缀，密钥项无默认值。"""

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import SettingsConfigDict

from lib.config import HttpAppSettings, RedisSettings, RelationalDbSettings

SERVICE_NAME = "auth-server"  # 服务名称
API_PREFIX = "/api/v1/auth"  # 对外接口路由前缀
INTERNAL_PREFIX = "/internal/v1"  # 内部接口路由前缀
DB_SCHEMA = "auth"  # 数据库 schema 名称
_MIN_JWT_SECRET_BYTES = 32  # JWT 密钥最小字节长度
# 关闭或清空旧密钥时的占位值集合
_DISABLED_SECRET_SENTINELS = frozenset({"", "null", "none", "false", "off"})


class Settings(HttpAppSettings, RelationalDbSettings, RedisSettings):
    """auth-server 服务配置模型，进程启动时加载并冻结。"""

    model_config = SettingsConfigDict(
        env_prefix="AUTH_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    app_name: str = SERVICE_NAME
    app_http_port: int = 8004
    db_schema: str = DB_SCHEMA

    # 主 JWT 签名密钥（至少 32 字节）
    jwt_secret: SecretStr = Field(min_length=32)
    # 轮换期同时接受的旧 JWT 密钥
    jwt_previous_secret: SecretStr | None = None

    @field_validator("jwt_previous_secret", mode="before")
    @classmethod
    def _validate_previous_secret(cls, value: object) -> object:
        """校验旧 JWT 密钥长度并将关闭占位值归一为 None。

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

    jwt_issuer: str = SERVICE_NAME
    jwt_access_ttl_s: int = Field(default=900, gt=0, le=900)
    jwt_refresh_ttl_s: int = 1_209_600

    # 边缘注入上游的签名头密钥
    edge_signing_secret: SecretStr = Field(min_length=32)
    # 内部接口服务级鉴权密钥
    edge_service_key: SecretStr = Field(min_length=32)
    edge_permission_ttl_s: int = 60

    # API 密钥散列校验结果缓存窗口（秒）
    api_key_verify_cache_ttl_s: int = Field(default=60, ge=1)
    # API 密钥最近使用时间写入节流间隔（秒）
    api_key_touch_interval_s: int = Field(default=60, ge=1)

    # 口令与 API 密钥散列并发上限
    argon2_password_max_concurrency: int = Field(default=2, ge=1)
    argon2_api_key_max_concurrency: int = Field(default=2, ge=1)

    login_max_attempts: int = 10
    login_window_s: int = 300

    signup_enabled: bool = False
    signup_max_attempts: int = 5
    signup_window_s: int = 3600
    signup_default_role: str = "viewer"

    def verification_keys(self) -> tuple[str, ...]:
        """返回当前有效的令牌校验密钥集合。"""
        keys = [self.jwt_secret.get_secret_value()]
        if self.jwt_previous_secret is not None:
            keys.append(self.jwt_previous_secret.get_secret_value())
        return tuple(keys)
