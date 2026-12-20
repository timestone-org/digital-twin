"""提供向认证服务查询用户有效权限码的客户端。"""

import uuid

import httpx
from pydantic import BaseModel, ValidationError

from lib.logging import get_logger
from realtime_hub.apps.channel.errors import UserCodesUnavailable

_logger = get_logger("realtime.usercodes")

# 用户权限内部查询端点路径
USER_CODES_PATH = "/internal/v1/users/{user_id}/permissions"
HEADER_USER_LOOKUP = "X-Auth-User-Lookup"  # 用户存在性响应头名
USER_LOOKUP_MISS = "miss"  # 用户不存在响应头取值
HTTP_NOT_FOUND = 404  # HTTP 未找到状态码


class AccountUnusable(Exception):
    """表示令牌对应账号已删除或已停用。"""


class _UserData(BaseModel):
    """用户权限查询响应的数据载荷。"""

    permissions: list[str]
    is_active: bool


class _UserEnvelope(BaseModel):
    """用户权限查询响应的统一信封。"""

    data: _UserData


class UserCodeSource:
    """查询用户当前有效权限码的客户端。"""

    def __init__(
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化用户权限客户端配置。Args: base_url, service_key, timeout_s。"""
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    async def codes_of(self, user_id: uuid.UUID) -> frozenset[str]:
        """获取指定用户当前的有效权限码集合。Args: user_id。"""
        user = await self._fetch(user_id)
        if user is None:
            _logger.warning(
                "user_codes_account_missing",
                "令牌对应的账号已不存在，握手将被拒绝",
                user_id=str(user_id),
            )
            raise AccountUnusable("令牌对应的账号不存在")
        if not user.is_active:
            _logger.warning(
                "user_codes_account_disabled",
                "令牌对应的账号已停用，握手将被拒绝",
                user_id=str(user_id),
            )
            raise AccountUnusable("账号已停用")
        return frozenset(user.permissions)

    async def _fetch(self, user_id: uuid.UUID) -> _UserData | None:
        """向认证服务请求用户权限数据。Args: user_id。"""
        try:
            client = self._client()
            response = await client.get(
                USER_CODES_PATH.format(user_id=user_id),
                headers={"X-Service-Key": self._service_key},
            )
            if (
                response.status_code == HTTP_NOT_FOUND
                and response.headers.get(HEADER_USER_LOOKUP) == USER_LOOKUP_MISS
            ):
                return None
            response.raise_for_status()
            return _UserEnvelope.model_validate(response.json()).data
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            _logger.error(
                "user_codes_unreachable",
                "取用户权限码失败，握手将被拒绝",
                base_url=self._base_url,
                error_type=type(error).__name__,
            )
            raise UserCodesUnavailable("无法确认权限，请稍后重连") from error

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
