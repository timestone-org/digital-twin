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
    """模型供应商那一面的长生命周期件。没配加密密钥时四格全是 `None`。

    ⚠ 四件同生共死：密钥、登录态读写、设备码登录、打上游的 http 客户端都吊在
    同一把 `AI_LLM_PROVIDER_SECRET` 上。没配即「这套部署没开目录」——
    对外端点如实回 503、内部目录回空，两个消费方退回各自环境变量那一档。
    ⚠ 收成一件而不是在容器上平铺四格：`build_container` 那一段贴着 50 行的上限。
    """

    #: 供应商密钥与登录令牌共用的加解密器（ADR-0039）
    cipher: SecretCipher | None = None
    #: 订阅账号登录态的读写与自动续期（ADR-0041）
    credentials: CredentialStore | None = None
    #: 设备码登录的两步
    device_login: DeviceLogin | None = None
    #: 打上游 OAuth 端点的客户端。⚠ 建了就要在关停时收掉（见 app.py）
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

    def hooks(self) -> tuple[LifespanHook, ...]:
        """在请求退出后释放目录专用客户端。"""
        hooks = [
            LifespanHook(
                name="catalog_cache",
                shutdown=self.cache.close,
                shutdown_order=97,
            )
        ]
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
    settings: Settings, owner: Assistant | Knowledge | None
) -> Container:
    """复用同一数据库连接池，目录表均显式限定 schema。Args: settings, owner。"""
    if owner is None:
        raise ValueError("至少启用一个 AI 功能")
    shared = owner.settings.model_copy(
        update={"redis_db": settings.catalog_redis_db}
    )
    cache = Cache(url=shared.url(), timeout_s=shared.redis_timeout_s)
    return Container(
        settings,
        owner.database,
        shared.edge_signing_secret,
        shared.edge_service_key,
        cache,
        IdempotencyStore(cache=cache, namespace="platform:dashboard"),
        _llm_parts(settings, owner.database, cache),
    )


def _llm_parts(
    settings: Settings, database: Database, cache: Cache
) -> LlmParts:
    """模型供应商那一面的四件；没配加密密钥就一件都不装（目录整个缺席）。

    ⚠ 客户端自己也带超时：逐个请求写的那份只兜住走 `_post` 的路径，
    而「每个跨进程调用必须有超时」守的是整条连接。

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
