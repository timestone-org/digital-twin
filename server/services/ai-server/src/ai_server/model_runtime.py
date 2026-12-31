"""提供模型目录与平台令牌客户端的进程内复用装配。"""

import asyncio
from dataclasses import dataclass
from typing import Protocol, cast

import httpx
from fastapi import FastAPI
from pydantic import SecretStr

from llmcore import CatalogCache, CatalogClient, CodexTokenClient


def _request_timeout_s(request: httpx.Request) -> float | None:
    """从请求扩展字段提取正数读取超时秒数。

    Args: request。
    """
    raw: object = request.extensions.get("timeout")
    if not isinstance(raw, dict):
        return None
    timeouts = cast("dict[str, object]", raw)
    read = timeouts.get("read")
    if (
        isinstance(read, (int, float))
        and not isinstance(read, bool)
        and read > 0
    ):
        return float(read)
    return None


class InProcessAsgiTransport(httpx.ASGITransport):
    """提供收敛应用异常与执行请求超时的进程内 ASGI 传输层。"""

    def __init__(self, app: FastAPI) -> None:
        """初始化不向调用方透传应用异常的进程内传输层。

        Args: app。
        """
        super().__init__(app=app, raise_app_exceptions=False)

    async def handle_async_request(
        self, request: httpx.Request
    ) -> httpx.Response:
        """执行进程内 ASGI 请求并按客户端配置施加超时。

        Args: request。
        """
        timeout_s = _request_timeout_s(request)
        if timeout_s is None:
            return await super().handle_async_request(request)
        try:
            async with asyncio.timeout(timeout_s):
                return await super().handle_async_request(request)
        except TimeoutError as error:
            raise httpx.ReadTimeout(
                "in-process request timed out", request=request
            ) from error


class ModelClientSettings(Protocol):
    """定义模型目录与令牌客户端所需的最小配置契约。"""

    @property
    def platform_base_url(self) -> str:
        """返回平台服务基础地址。"""
        ...

    @property
    def edge_service_key(self) -> SecretStr:
        """返回内部服务调用密钥。"""
        ...

    @property
    def llm_catalog_timeout_s(self) -> float:
        """返回模型目录请求超时（秒）。"""
        ...

    @property
    def llm_catalog_refresh_s(self) -> float:
        """返回模型目录刷新周期（秒）。"""
        ...

    @property
    def llm_login_timeout_s(self) -> float:
        """返回令牌客户端请求超时（秒）。"""
        ...


@dataclass(frozen=True)
class ModelClients:
    """封装目录缓存与平台令牌客户端。"""

    catalog: CatalogCache
    tokens: CodexTokenClient


@dataclass(frozen=True)
class _Connection:
    """表示客户端连接地址、密钥与超时参数。"""

    base_url: str
    service_key: SecretStr
    timeout_s: float


class ModelClientsFactory:
    """按有效连接配置复用模型目录缓存与平台令牌客户端。"""

    def __init__(self, *, origin: str | None = None) -> None:
        """初始化客户端复用工厂。

        Args: origin。
        """
        self._origin = origin
        self._sources: list[CatalogClient] = []
        self._catalogs: dict[tuple[_Connection, float], CatalogCache] = {}
        self._tokens: dict[_Connection, CodexTokenClient] = {}

    def bind_catalog(self, app: FastAPI) -> None:
        """将已创建客户端绑定到进程内 ASGI 应用。

        Args: app。
        """
        transport = InProcessAsgiTransport(app)
        for source in self._sources:
            source.use_transport(transport)
        for client in self._tokens.values():
            client.use_transport(transport)

    async def aclose(self) -> None:
        """关闭已创建的目录与令牌 HTTP 客户端。"""
        for source in self._sources:
            await source.aclose()
        for client in self._tokens.values():
            await client.aclose()

    def build(self, settings: ModelClientSettings) -> ModelClients:
        """按配置获取或创建模型目录缓存与令牌客户端。

        Args: settings。
        """
        url = (self._origin or settings.platform_base_url).rstrip("/")
        key = settings.edge_service_key
        catalog = _Connection(url, key, settings.llm_catalog_timeout_s)
        tokens = _Connection(url, key, settings.llm_login_timeout_s)
        return ModelClients(
            catalog=self._catalog(catalog, settings.llm_catalog_refresh_s),
            tokens=self._token_client(tokens),
        )

    def _catalog(self, connection: _Connection, ttl_s: float) -> CatalogCache:
        """按连接参数与缓存有效期获取或创建目录缓存。

        Args: connection, ttl_s。
        """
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
        """按连接参数获取或创建平台令牌客户端。

        Args: connection。
        """
        if connection not in self._tokens:
            self._tokens[connection] = CodexTokenClient(
                base_url=connection.base_url,
                service_key=connection.service_key.get_secret_value(),
                timeout_s=connection.timeout_s,
            )
        return self._tokens[connection]
