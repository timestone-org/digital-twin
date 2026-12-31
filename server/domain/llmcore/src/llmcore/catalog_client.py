"""提供从平台拉取并按 TTL 缓存模型目录的客户端与缓存能力。"""

import asyncio
import time
from collections.abc import Callable
from typing import Protocol

import httpx
from pydantic import BaseModel, ConfigDict, ValidationError

from lib.errors import DependencyUnavailable
from lib.logging import get_logger
from llmcore.catalog import EMPTY_CATALOG, CatalogMalformed, ModelCatalog

_logger = get_logger("chat.llm.catalog")

CATALOG_PATH = "/internal/v1/platform/llm-catalog"  # 平台内部目录接口路径
SERVICE_KEY_HEADER = "X-Service-Key"  # 服务间鉴权请求头名

Clock = Callable[[], float]


class CatalogUnavailable(DependencyUnavailable):
    """表示当前无法获取模型目录的异常。"""

    code = 52204


class CatalogSource(Protocol):
    """定义消费方读取与刷新模型目录的协议。"""

    def snapshot(self) -> ModelCatalog:
        """返回最近一次获取的模型目录；尚未获取时返回空目录。"""
        ...

    async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
        """在缓存过期或强制刷新时重新拉取目录；失败时保留现有目录。

        Args: is_forced。
        """
        ...


class _Envelope(BaseModel):
    """描述统一响应信封的校验结构。"""

    model_config = ConfigDict(extra="ignore")

    data: object = None


class CatalogClient:
    """提供调用平台内部接口获取模型目录的异步客户端。"""

    def __init__(
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化模型目录客户端配置。

        Args: base_url, service_key, timeout_s。
        """
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    def use_transport(self, transport: httpx.AsyncBaseTransport) -> None:
        """替换底层 HTTP 传输层。

        Args: transport。
        """
        self._transport = transport
        self._http = None

    def _client(self) -> httpx.AsyncClient:
        """获取复用的异步 HTTP 客户端实例。"""
        if self._http is None or self._http.is_closed:
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                timeout=self._timeout_s,
                transport=self._transport,
            )
        return self._http

    async def aclose(self) -> None:
        """关闭复用的异步 HTTP 客户端并释放连接资源。"""
        http, self._http = self._http, None
        if http is not None and not http.is_closed:
            await http.aclose()

    async def fetch(self) -> ModelCatalog:
        """拉取一次全量模型目录；失败时抛 CatalogUnavailable。"""
        try:
            response = await self._client().get(
                CATALOG_PATH,
                headers={SERVICE_KEY_HEADER: self._service_key},
            )
            response.raise_for_status()
            envelope = _Envelope.model_validate(response.json())
            return ModelCatalog.from_wire(envelope.data)
        except (
            httpx.HTTPError,
            ValidationError,
            ValueError,
            CatalogMalformed,
        ) as error:
            raise CatalogUnavailable("模型目录暂时拉不到") from error


class CatalogCache:
    """按 TTL 缓存模型目录并提供刷新与核实能力。"""

    def __init__(
        self,
        client: CatalogClient,
        *,
        ttl_s: float,
        clock: Clock = time.monotonic,
    ) -> None:
        """初始化模型目录缓存及其刷新周期。

        Args: client, ttl_s, clock。
        """
        self._client = client
        self._ttl_s = ttl_s
        self._clock = clock
        self._catalog = EMPTY_CATALOG
        self._fetched_at: float | None = None
        self._is_failing = False
        self._lock = asyncio.Lock()

    def snapshot(self) -> ModelCatalog:
        """返回最近一次获取的模型目录；尚未获取时返回空目录。"""
        return self._catalog

    @property
    def is_stale(self) -> bool:
        """判断当前缓存目录是否已超过 TTL。"""
        if self._fetched_at is None:
            return True
        return self._clock() - self._fetched_at >= self._ttl_s

    async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
        """在缓存过期或强制刷新时更新目录；失败时保留现有目录。

        Args: is_forced。
        """
        if not is_forced and not self.is_stale:
            return self._catalog
        async with self._lock:
            if not is_forced and not self.is_stale:
                return self._catalog
            await self._pull()
        return self._catalog

    async def confirm_current(self) -> ModelCatalog:
        """强制拉取并确认最新模型目录；无法确认时抛 CatalogUnavailable。"""
        catalog = await self.refresh(is_forced=True)
        if self._is_failing:
            raise CatalogUnavailable("无法确认最新的模型分配")
        return catalog

    async def aclose(self) -> None:
        """关闭底层目录客户端持有的网络资源。"""
        await self._client.aclose()

    async def _pull(self) -> None:
        """向远端拉取一次模型目录并更新缓存状态。"""
        try:
            fetched = await self._client.fetch()
        except CatalogUnavailable as error:
            self._fetched_at = self._clock()
            if not self._is_failing:
                _logger.warning(
                    "llm_catalog_refresh_failed",
                    "模型目录拉不到，沿用陈旧的那一份",
                    error_type=type(error.__cause__ or error).__name__,
                    is_stale=True,
                )
            self._is_failing = True
            return
        changed = fetched.version != self._catalog.version
        self._catalog = fetched
        self._fetched_at = self._clock()
        if self._is_failing or changed:
            _logger.info(
                "llm_catalog_refreshed",
                "模型目录已更新",
                version=fetched.version,
                providers=len(fetched.providers),
            )
        self._is_failing = False
