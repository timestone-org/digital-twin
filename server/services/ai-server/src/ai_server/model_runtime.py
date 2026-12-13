"""模型目录和平台令牌客户端的进程内装配。"""

from dataclasses import dataclass
from typing import Protocol

import httpx
from fastapi import FastAPI
from pydantic import SecretStr

from llmcore import CatalogCache, CatalogClient, CodexTokenClient


class ModelClientSettings(Protocol):
    """两组功能配置共用的目录与令牌连接参数。"""

    @property
    def platform_base_url(self) -> str: ...

    @property
    def edge_service_key(self) -> SecretStr: ...

    @property
    def llm_catalog_timeout_s(self) -> float: ...

    @property
    def llm_catalog_refresh_s(self) -> float: ...

    @property
    def llm_login_timeout_s(self) -> float: ...


@dataclass(frozen=True)
class ModelClients:
    """供业务按各自用途装配适配器的客户端。"""

    catalog: CatalogCache
    tokens: CodexTokenClient


@dataclass(frozen=True)
class _Connection:
    base_url: str
    service_key: SecretStr
    timeout_s: float


class ModelClientsFactory:
    """在同一进程内复用有效配置相同的客户端与目录缓存。"""

    def __init__(self, *, origin: str | None = None) -> None:
        self._origin = origin
        self._sources: list[CatalogClient] = []
        self._catalogs: dict[tuple[_Connection, float], CatalogCache] = {}
        self._tokens: dict[_Connection, CodexTokenClient] = {}

    def bind_catalog(self, app: FastAPI) -> None:
        """进程内复用同一套受保护的目录与令牌入口。Args: app。"""
        transport = httpx.ASGITransport(app=app)
        for source in self._sources:
            source.use_transport(transport)
        for client in self._tokens.values():
            client.use_transport(transport)

    def build(self, settings: ModelClientSettings) -> ModelClients:
        """按模块已校验的设置装配。Args: settings。"""
        url = (self._origin or settings.platform_base_url).rstrip("/")
        key = settings.edge_service_key
        catalog = _Connection(url, key, settings.llm_catalog_timeout_s)
        tokens = _Connection(url, key, settings.llm_login_timeout_s)
        return ModelClients(
            catalog=self._catalog(catalog, settings.llm_catalog_refresh_s),
            tokens=self._token_client(tokens),
        )

    def _catalog(self, connection: _Connection, ttl_s: float) -> CatalogCache:
        cache_key = (connection, ttl_s)
        if cache_key not in self._catalogs:
            source = CatalogClient(
                base_url=connection.base_url,
                service_key=connection.service_key.get_secret_value(),
                timeout_s=connection.timeout_s,
            )
            self._sources.append(source)
            self._catalogs[cache_key] = CatalogCache(
                source,
                ttl_s=ttl_s,
            )
        return self._catalogs[cache_key]

    def _token_client(self, connection: _Connection) -> CodexTokenClient:
        if connection not in self._tokens:
            self._tokens[connection] = CodexTokenClient(
                base_url=connection.base_url,
                service_key=connection.service_key.get_secret_value(),
                timeout_s=connection.timeout_s,
            )
        return self._tokens[connection]
