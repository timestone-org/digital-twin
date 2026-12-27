"""提供带委托身份透传与统一信封解包的异步 HTTP 客户端基类。"""

from abc import ABC, abstractmethod
from typing import Any, cast
from urllib.parse import quote

import httpx
from pydantic import BaseModel, ValidationError

from ai_assistant.upstream.identity import DelegatedIdentity
from lib.logging import current_traceparent


class _Envelope(BaseModel):
    """表示上游统一响应信封。"""

    data: object = None


class DelegatedEnvelopeClient(ABC):
    """封装委托身份续签、链路透传与响应信封解包的异步客户端基类。"""

    def __init__(
        self,
        *,
        base_url: str,
        timeout_s: float,
        identity: DelegatedIdentity | None = None,
    ) -> None:
        """初始化上游客户端连接地址、超时与可选委托身份。

        Args: base_url, timeout_s, identity。
        """
        self._base_url = base_url.rstrip("/")
        self._timeout_s = timeout_s
        self._identity = identity
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    def use_transport(self, transport: httpx.AsyncBaseTransport) -> None:
        """替换底层传输层供测试注入，须在首次调用前设置。

        Args: transport。
        """
        self._transport = transport

    async def close(self) -> None:
        """关闭客户端并释放占用的网络资源。"""
        http, self._http = self._http, None
        if http is not None:
            await http.aclose()

    def _client(self) -> httpx.AsyncClient:
        """获取已配置的异步 HTTP 客户端实例。"""
        if self._http is None:
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                timeout=self._timeout_s,
                transport=self._transport,
            )
        return self._http

    async def _fresh(self, headers: dict[str, str]) -> dict[str, str]:
        """在需要时续签并返回可用于请求的身份头。

        Args: headers。
        """
        if self._identity is None:
            return headers
        return await self._identity.fresh(headers)

    async def _call(
        self,
        method: str,
        path: str,
        headers: dict[str, str],
        *,
        extra_headers: dict[str, str] | None = None,
        **options: Any,
    ) -> object:
        """发送请求并提取上游响应信封中的数据载荷。

        Args: method, path, headers, extra_headers, options。
        """
        try:
            fresh = await self._fresh(headers)
            if extra_headers:
                fresh = {**fresh, **extra_headers}
            response = await self._client().request(
                method, path, headers=with_trace(fresh), **options
            )
            response.raise_for_status()
            if not response.content:
                return None
            return _Envelope.model_validate(response.json()).data
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            raise self._translate_error(path, error) from error

    @abstractmethod
    def _translate_error(self, path: str, error: Exception) -> Exception:
        """将底层调用异常映射为具体上游服务的领域不可用异常。

        Args: path, error。
        """


def path_segment(value: str) -> str:
    """将路径参数值转义为安全的单个 URL 路径段。

    Args: value。
    """
    return quote(value, safe="").replace(".", "%2E")


def with_trace(headers: dict[str, str]) -> dict[str, str]:
    """为请求头补充当前链路的 traceparent。

    Args: headers。
    """
    return {**headers, "traceparent": current_traceparent()}


def status_of(error: Exception) -> int | None:
    """提取异常关联的上游 HTTP 状态码。Args: error。"""
    if isinstance(error, httpx.HTTPStatusError):
        return error.response.status_code
    return None


def said(response: httpx.Response) -> str:
    """提取上游错误响应信封中的提示消息。

    Args: response。
    """
    try:
        body: object = response.json()
    except ValueError:
        return ""
    if not isinstance(body, dict):
        return ""
    message = cast("dict[str, object]", body).get("message")
    if not isinstance(message, str) or not message.strip():
        return ""
    return f"：{message.strip()}"
