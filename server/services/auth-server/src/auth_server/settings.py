"""auth-server 的配置。继承 lib 的基类，只加本服务字段。

变量名 = `AUTH_<组>_<键>`。密钥类一律无默认值——缺失即拒绝启动。
"""

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import SettingsConfigDict

from lib.config import HttpAppSettings, PostgresSettings, RedisSettings

SERVICE_NAME = "auth-server"
API_PREFIX = "/api/v1/auth"
INTERNAL_PREFIX = "/internal/v1"
DB_SCHEMA = "auth"
# HS256 推荐最小密钥长度（字节）
_MIN_JWT_SECRET_BYTES = 32
# 运维在清空或禁用旧密钥时常见的占位写法，统一归为 None 而不作为弱密钥启用
_DISABLED_SECRET_SENTINELS = frozenset({"", "null", "none", "false", "off"})


class Settings(HttpAppSettings, PostgresSettings, RedisSettings):
    """进程启动时构造一次并冻结。"""

    model_config = SettingsConfigDict(
        env_prefix="AUTH_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    app_name: str = SERVICE_NAME
    app_http_port: int = 8004
    postgres_schema: str = DB_SCHEMA

    # 32 字节以下的 HMAC 密钥低于 HS256 的推荐强度
    jwt_secret: SecretStr = Field(min_length=32)
    # 轮换期同时接受的旧密钥；缺省即不接受旧令牌
    jwt_previous_secret: SecretStr | None = None

    @field_validator("jwt_previous_secret", mode="before")
    @classmethod
    def _validate_previous_secret(cls, value: object) -> object:
        """关闭占位值归为 None，其余旧密钥与主密钥同口径要求 ≥ 32 字节。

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

    # 边缘注入上游的签名头密钥，与各上游服务共享同一取值
    edge_signing_secret: SecretStr = Field(min_length=32)
    # /internal/ 的服务级密钥，逐字 compare_digest 比较
    edge_service_key: SecretStr = Field(min_length=32)
    edge_permission_ttl_s: int = 60

    # API 密钥的 argon2 校验结果缓存窗口。⚠ 缓存的只是「这串明文的散列对得上」，
    # 吊销、过期、账号停用每次认证都回库判定，不受它影响。
    # 不缓存的话，`/verify` 那 500ms 的超时挡不住 argon2，全站会整片按拒绝处理。
    api_key_verify_cache_ttl_s: int = Field(default=60, ge=1)
    # `last_used_at` 的写库节流。每次认证一次 UPDATE 会把全站前置的读链路
    # 变成写链路，而这个字段只需要回答「这枚密钥还有人用吗」。
    api_key_touch_interval_s: int = Field(default=60, ge=1)

    # argon2 两条通道的并发上限。每路约占 64MiB，默认合计 4 路约 256MiB。
    # API 密钥单独一条：登录突发时 /verify 的缓存未命中不必排在它们后面。
    argon2_password_max_concurrency: int = Field(default=2, ge=1)
    argon2_api_key_max_concurrency: int = Field(default=2, ge=1)

    login_max_attempts: int = 10
    login_window_s: int = 300

    signup_enabled: bool = False
    signup_max_attempts: int = 5
    signup_window_s: int = 3600
    signup_default_role: str = "viewer"

    def verification_keys(self) -> tuple[str, ...]:
        """令牌校验密钥集：主密钥 + 轮换期的旧密钥。"""
        keys = [self.jwt_secret.get_secret_value()]
        if self.jwt_previous_secret is not None:
            keys.append(self.jwt_previous_secret.get_secret_value())
        return tuple(keys)
