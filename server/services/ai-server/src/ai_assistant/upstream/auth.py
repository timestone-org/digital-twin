"""提供 auth-server 内部身份头续签客户端。"""

import httpx

from lib.auth import IDENTITY_HEADERS
from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger

_logger = get_logger("assistant.upstream.auth")

_REISSUE = "/internal/v1/users/{user_id}/edge-headers"  # 身份头续签端点


class AuthUnavailable(DependencyUnavailable):
    """表示 auth-server 不可用导致身份续签失败。"""

    code = 52213


class AuthClient:
    """调用 auth-server 内部接口续签用户身份头。"""

    def __init__(
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化客户端连接与超时配置。

        Args: base_url, service_key, timeout_s。
        """
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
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

    async def reissue_headers(self, user_id: str) -> dict[str, str]:
        """为指定用户重新签发并返回新的身份头集合。

        Args: user_id。
        """
        path = _REISSUE.format(user_id=user_id)
        try:
            response = await self._client().get(
                path,
                headers={
                    "X-Service-Key": self._service_key,
                    "traceparent": current_traceparent(),
                },
            )
            response.raise_for_status()
        except httpx.HTTPError as error:
            _logger.warning(
                "identity_reissue_failed",
                "身份续签失败",
                error_type=type(error).__name__,
            )
            raise AuthUnavailable(_reason(error)) from error
        return {
            name: response.headers[name]
            for name in IDENTITY_HEADERS
            if response.headers.get(name)
        }

    def _client(self) -> httpx.AsyncClient:
        """获取已配置的异步 HTTP 客户端实例。"""
        if self._http is None:
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                timeout=self._timeout_s,
                transport=self._transport,
            )
        return self._http


def _reason(error: httpx.HTTPError) -> str:
    """将异常转换为面向用户的失败说明。

    Args: error。
    """
    if isinstance(error, httpx.HTTPStatusError):
        return f"auth 回了 {error.response.status_code}，身份续不上"
    return "auth 没答上来，身份续不上"
