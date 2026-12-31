"""模型目录共享入口的连接、凭据与关停。"""

from dataclasses import dataclass

import httpx
from pydantic import SecretStr

from ai_assistant.container import Container as Assistant
from ai_server.apps.llm_providers.services import (
    HTTP_TIMEOUT_S,
    CredentialStore,
    DeviceLogin,
    OAuthClient,
)
from ai_server.settings import Settings
from knowledge_server.container import Container as Knowledge
from lib.cache import Cache
from lib.crypto import SecretCipher
from lib.db import Database
from lib.idempotency import IdempotencyStore
from lib.lifespan import LifespanHook


@dataclass(frozen=True)
class LlmParts:
    """模型供应商功能相关的长生命周期组件集合。设计见 ADR-0039、ADR-0041。"""

    #: 供应商密钥与登录令牌共用的加解密器
    cipher: SecretCipher | None = None
    #: 订阅账号登录态读写与自动续期组件
    credentials: CredentialStore | None = None
    #: 设备码登录流程服务
    device_login: DeviceLogin | None = None
    #: 供应商 OAuth 通信客户端
    oauth_http: httpx.AsyncClient | None = None


@dataclass(frozen=True)
class Container:
    """沿用目录命名空间，数据库连接由启用模块托管。"""

    settings: Settings
    database: Database
    edge_signing_secret: SecretStr
    edge_service_key: SecretStr
    cache: Cache
    idempotency: IdempotencyStore
    llm: LlmParts
    is_cache_owned: bool = True

    def hooks(self) -> tuple[LifespanHook, ...]:
        """在请求退出后释放目录专用客户端。"""
        hooks: list[LifespanHook] = []
        if self.is_cache_owned:
            hooks.append(
                LifespanHook(
                    name="catalog_cache",
                    shutdown=self.cache.close,
                    shutdown_order=97,
                )
            )
        if self.llm.oauth_http is not None:
            hooks.append(
                LifespanHook(
                    name="llm_oauth",
                    shutdown=self.llm.oauth_http.aclose,
                    shutdown_order=95,
                )
            )
        return tuple(hooks)


def build_catalog_container(
    settings: Settings,
    owner: Assistant | Knowledge | None,
    *,
    cache: Cache | None = None,
) -> Container:
    """复用同一数据库连接池，目录表均显式限定 schema。

    Args: settings, owner, cache。
    """
    if owner is None:
        raise ValueError("至少启用一个 AI 功能")
    shared = owner.settings.model_copy(
        update={"redis_db": settings.catalog_redis_db}
    )
    is_cache_owned = cache is None
    resolved_cache = (
        Cache(url=shared.url(), timeout_s=shared.redis_timeout_s)
        if cache is None
        else cache
    )
    return Container(
        settings,
        owner.database,
        shared.edge_signing_secret,
        shared.edge_service_key,
        resolved_cache,
        IdempotencyStore(cache=resolved_cache, namespace="platform:dashboard"),
        _llm_parts(settings, owner.database, resolved_cache),
        is_cache_owned=is_cache_owned,
    )


def _llm_parts(
    settings: Settings, database: Database, cache: Cache
) -> LlmParts:
    """构建模型供应商相关组件集合。

    Args: settings, database, cache。
    """
    secret = settings.llm_provider_secret
    if secret is None:
        return LlmParts()
    cipher = SecretCipher(secret.get_secret_value(), label="llm-provider")
    http = httpx.AsyncClient(timeout=HTTP_TIMEOUT_S)
    store = CredentialStore(
        sessions=database.session,
        cipher=cipher,
        oauth=OAuthClient(http),
        cache=cache,
    )
    login = DeviceLogin(oauth=OAuthClient(http), cache=cache, store=store)
    return LlmParts(
        cipher=cipher, credentials=store, device_login=login, oauth_http=http
    )
