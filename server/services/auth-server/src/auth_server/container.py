"""提供 auth-server 依赖容器定义与装配入口。"""

from dataclasses import dataclass, replace

from auth_server.apps.auth.services import (
    ApiKeyService,
    AuthService,
    BoundedHasher,
    RouteRuleCache,
    TokenService,
    VerifyService,
)
from auth_server.settings import Settings
from lib.auth import JwtCodec, PasswordHasher
from lib.cache import Cache
from lib.db import Database, PoolProfile
from lib.ratelimit import FixedWindowLimiter
from lib.utils.timeutils import Clock, utcnow


@dataclass(frozen=True)
class Container:
    """保存服务进程内的长生命周期协作对象。"""

    settings: Settings
    database: Database
    cache: Cache
    hasher: BoundedHasher
    tokens: TokenService
    api_keys: ApiKeyService
    auth: AuthService
    verify: VerifyService
    rules: RouteRuleCache


def _build_database(settings: Settings) -> Database:
    """按配置创建数据库连接对象。

    Args: settings。
    """
    return Database(
        dsn=settings.dsn(),
        profile=PoolProfile(
            pool_size=settings.postgres_pool_size,
            max_overflow=settings.postgres_pool_overflow,
            connect_timeout_s=settings.postgres_connect_timeout_s,
            statement_timeout_ms=settings.postgres_statement_timeout_ms,
            lock_timeout_ms=settings.postgres_lock_timeout_ms,
        ),
        search_path=settings.postgres_schema,
    )


def _build_tokens(settings: Settings, cache: Cache) -> TokenService:
    """按配置与缓存创建令牌服务。

    Args: settings, cache。
    """
    return TokenService(
        codec=JwtCodec(
            signing_key=settings.jwt_secret.get_secret_value(),
            verification_keys=settings.verification_keys(),
            issuer=settings.jwt_issuer,
        ),
        cache=cache,
        access_ttl_s=settings.jwt_access_ttl_s,
        refresh_ttl_s=settings.jwt_refresh_ttl_s,
    )


def _build_hashers(settings: Settings) -> tuple[BoundedHasher, BoundedHasher]:
    """按配置创建口令与 API 密钥散列器。

    Args: settings。
    """
    hasher = PasswordHasher()
    return (
        BoundedHasher(
            hasher,
            max_concurrency=settings.argon2_password_max_concurrency,
            name="password",
        ),
        BoundedHasher(
            hasher,
            max_concurrency=settings.argon2_api_key_max_concurrency,
            name="api-key",
        ),
    )


def _build_auth(
    settings: Settings,
    *,
    cache: Cache,
    tokens: TokenService,
    api_keys: ApiKeyService,
    hasher: BoundedHasher,
) -> AuthService:
    """按配置与协作依赖创建认证服务。

    Args: settings, cache, tokens, api_keys, hasher。
    """
    login_limiter = FixedWindowLimiter(
        cache=cache,
        namespace="login",
        limit=settings.login_max_attempts,
        window_s=settings.login_window_s,
        message="登录失败次数过多，请稍后再试",
    )
    return AuthService(
        tokens=tokens,
        api_keys=api_keys,
        hasher=hasher,
        login_limiter=login_limiter,
        account_login_limiter=replace(login_limiter, namespace="login-account"),
        signup_limiter=FixedWindowLimiter(
            cache=cache,
            namespace="signup",
            limit=settings.signup_max_attempts,
            window_s=settings.signup_window_s,
        ),
        signup_enabled=settings.signup_enabled,
        signup_default_role=settings.signup_default_role,
        clock=api_keys.clock,
    )


def build_container(settings: Settings, *, clock: Clock = utcnow) -> Container:
    """按配置装配依赖容器。

    Args: settings, clock（可选自定义时钟）。
    """
    cache = Cache(url=settings.url(), timeout_s=settings.redis_timeout_s)
    hasher, api_key_hasher = _build_hashers(settings)
    tokens = _build_tokens(settings, cache)
    rules = RouteRuleCache(clock=clock)
    api_keys = ApiKeyService(
        hasher=api_key_hasher,
        cache=cache,
        clock=clock,
        verify_cache_ttl_s=settings.api_key_verify_cache_ttl_s,
        touch_interval_s=settings.api_key_touch_interval_s,
        verify_cache_timeout_s=min(settings.redis_timeout_s, 0.12),
    )
    return Container(
        settings=settings,
        database=_build_database(settings),
        cache=cache,
        hasher=hasher,
        tokens=tokens,
        api_keys=api_keys,
        auth=_build_auth(
            settings,
            cache=cache,
            tokens=tokens,
            api_keys=api_keys,
            hasher=hasher,
        ),
        verify=VerifyService(
            tokens=tokens,
            api_keys=api_keys,
            rules=rules,
            signing_secret=(settings.edge_signing_secret.get_secret_value()),
            header_ttl_s=settings.edge_permission_ttl_s,
            clock=clock,
        ),
        rules=rules,
    )
