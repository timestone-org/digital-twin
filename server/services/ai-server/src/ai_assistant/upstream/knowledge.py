"""提供知识库只读查询客户端。"""

from http import HTTPStatus
from typing import Any, Final, cast
from urllib.parse import quote

import httpx
from pydantic import BaseModel, ValidationError

from ai_assistant.upstream.identity import DelegatedIdentity
from lib.errors import AppError, DependencyUnavailable
from lib.logging import current_traceparent, get_logger

_logger = get_logger("assistant.upstream.knowledge")

MISSING_CHUNK_CODE: Final[int] = 42318  # 知识块不存在业务错误码
_BASES = "/api/v1/knowledge/knowledge-bases"  # 知识库基础端点


class KnowledgeUnavailable(DependencyUnavailable):
    """表示知识库请求失败或不可用，携带可选上游状态码。"""

    code = 52211

    def __init__(self, message: str, *, upstream_status: int | None = None):
        """初始化异常消息与可选的上游状态码。

        Args: message, upstream_status。
        """
        super().__init__(message)
        self.upstream_status = upstream_status


class KnowledgeObjectNotFound(AppError):
    """指定知识块已不属于本次读取的知识库。"""

    code = 42204
    http_status = 404


class _Envelope(BaseModel):
    """表示上游统一响应信封。"""

    data: object = None


class KnowledgeClient:
    """以调用者身份访问知识库只读接口。"""

    def __init__(
        self,
        *,
        base_url: str,
        timeout_s: float,
        identity: DelegatedIdentity | None = None,
    ) -> None:
        """初始化知识库客户端连接与超时配置。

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

    async def list_bases(
        self, headers: dict[str, str], *, page: int = 1, size: int = 20
    ) -> object:
        """分页列出当前用户可见的知识库。

        Args: headers, page, size。
        """
        return await self._call(
            "GET", _BASES, headers, params={"page": page, "size": size}
        )

    async def search(
        self, headers: dict[str, str], base_id: str, body: dict[str, Any]
    ) -> object:
        """在指定知识库中执行检索。

        Args: headers, base_id, body。
        """
        return await self._call(
            "POST",
            f"{_BASES}/{quote(base_id, safe='').replace('.', '%2E')}:search",
            headers,
            json=body,
        )

    async def read_chunk(
        self,
        headers: dict[str, str],
        base_id: str,
        chunk_id: str,
        window: tuple[int, int] = (0, 4000),
    ) -> object:
        """按调用者身份读取知识块正文窗口。

        Args: headers, base_id, chunk_id, window。
        """
        base = quote(base_id, safe="").replace(".", "%2E")
        chunk = quote(chunk_id, safe="").replace(".", "%2E")
        try:
            return await self._call(
                "GET",
                f"{_BASES}/{base}/chunks/{chunk}",
                headers,
                params={"offset": window[0], "limit": window[1]},
            )
        except KnowledgeUnavailable as error:
            if (
                error.upstream_status == HTTPStatus.NOT_FOUND
                and _missing_chunk(error.__cause__)
            ):
                raise KnowledgeObjectNotFound(
                    "知识块不存在，请重新检索取得当前块身份"
                ) from error
            raise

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
        **options: Any,
    ) -> object:
        """发送请求并提取上游响应信封中的数据载荷。

        Args: method, path, headers, options。
        """
        try:
            fresh = await self._fresh(headers)
            response = await self._client().request(
                method, path, headers=_with_trace(fresh), **options
            )
            response.raise_for_status()
            if not response.content:
                return None
            return _Envelope.model_validate(response.json()).data
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            _logger.warning(
                "knowledge_call_failed",
                "打知识库失败",
                path=path,
                error_type=type(error).__name__,
            )
            raise KnowledgeUnavailable(
                _reason(error), upstream_status=_status_of(error)
            ) from error


def _with_trace(headers: dict[str, str]) -> dict[str, str]:
    """为请求头补充当前链路的 traceparent。

    Args: headers。
    """
    return {**headers, "traceparent": current_traceparent()}


def _status_of(error: Exception) -> int | None:
    """提取异常关联的上游 HTTP 状态码。Args: error。"""
    if isinstance(error, httpx.HTTPStatusError):
        return error.response.status_code
    return None


def _reason(error: Exception) -> str:
    """将上游调用异常转换为面向用户的失败说明。

    Args: error。
    """
    if (
        not isinstance(error, httpx.HTTPStatusError)
        or not error.response.is_client_error
    ):
        return "知识库暂时不可用"
    status = error.response.status_code
    return f"知识库回了 {status}{_said(error.response)}"


def _said(response: httpx.Response) -> str:
    """提取上游错误响应信封中的提示消息。Args: response。"""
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


def _missing_chunk(cause: BaseException | None) -> bool:
    """判断异常原因是否为知识块不存在错误。

    Args: cause。
    """
    if not isinstance(cause, httpx.HTTPStatusError):
        return False
    try:
        payload: object = cause.response.json()
    except ValueError:
        return False
    if not isinstance(payload, dict):
        return False
    code = cast("dict[str, object]", payload).get("code")
    return type(code) is int and code == MISSING_CHUNK_CODE
