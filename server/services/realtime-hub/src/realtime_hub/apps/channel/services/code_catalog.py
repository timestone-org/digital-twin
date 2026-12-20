"""提供向认证服务查询权限码目录的只读客户端。"""

import httpx
from pydantic import BaseModel, ValidationError

from lib.logging import get_logger
from realtime_hub.apps.channel.errors import CodeCatalogUnavailable

_logger = get_logger("realtime.catalog")

CODES_PATH = "/internal/v1/permission-codes"  # 权限码目录内部端点路径


class _CodesData(BaseModel):
    """权限码目录响应的数据载荷。"""

    codes: list[str]


class _CodesEnvelope(BaseModel):
    """权限码目录响应的统一信封。"""

    data: _CodesData


class CodeCatalog:
    """查询已登记权限码目录的客户端。"""

    def __init__(
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化权限码目录客户端配置。

        Args: base_url, service_key, timeout_s。
        """
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    async def known_codes(self) -> frozenset[str]:
        """获取全部已登记的权限码集合。"""
        try:
            client = self._client()
            response = await client.get(
                CODES_PATH, headers={"X-Service-Key": self._service_key}
            )
            response.raise_for_status()
            envelope = _CodesEnvelope.model_validate(response.json())
            return frozenset(envelope.data.codes)
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            _logger.error(
                "code_catalog_unreachable",
                "取权限码目录失败，登记将被拒绝",
                base_url=self._base_url,
                error_type=type(error).__name__,
            )
            raise CodeCatalogUnavailable(
                "无法校验权限码，请稍后重试"
            ) from error

    def _client(self) -> httpx.AsyncClient:
        """获取可复用的异步 HTTP 客户端实例。"""
        if self._http is None:
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                timeout=self._timeout_s,
                transport=self._transport,
            )
        return self._http

    async def close(self) -> None:
        """关闭客户端持有的 HTTP 连接池。"""
        http, self._http = self._http, None
        if http is not None:
            await http.aclose()
