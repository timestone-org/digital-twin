"""提供向平台领取订阅账号可用令牌的内部客户端（ADR-0041）。"""

import datetime as dt
from dataclasses import dataclass
from typing import Any, cast

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from lib.errors import DependencyUnavailable
from llmcore.errors import ModelDisabled

# 平台内部领取令牌接口路径
CODEX_LEASE_PATH = "/internal/v1/platform/llm-credentials/{id}:token"
SERVICE_KEY_HEADER = "X-Service-Key"  # 服务间鉴权请求头名

_NOT_CONNECTED = 404  # 未连接状态码
_RECONNECT_NEEDED = 409  # 需重新授权状态码


class CredentialNotConnected(ModelDisabled):
    """表示订阅账号尚未登录或登录态已失效的异常。"""

    code = 52205


class CredentialUnavailable(DependencyUnavailable):
    """表示当前无法获取订阅账号登录态的异常。"""

    code = 52206


@dataclass(frozen=True)
class LeasedToken:
    """表示平台下发的短时可用令牌信息。"""

    access_token: str
    account_id: str | None
    plan_type: str | None
    expires_at: dt.datetime


class CodexTokenClient:
    """提供向平台内部凭据接口领取短时令牌的异步客户端。"""

    def __init__(
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化令牌客户端配置。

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

    async def usable(self, provider: str) -> LeasedToken:
        """领取指定供应商当前可用的短时令牌。

        Args: provider。
        """
        response = await self._sent(provider)
        if response.status_code == _NOT_CONNECTED:
            raise CredentialNotConnected(
                "这一路订阅账号还没登录，去模型管理页登录一次"
            )
        if response.status_code == _RECONNECT_NEEDED:
            raise CredentialNotConnected(
                "这一路订阅账号的登录已失效，去模型管理页重新登录一次"
            )
        return _leased(response)

    async def _sent(self, provider: str) -> httpx.Response:
        """发送令牌领取请求并将传输异常转换为 CredentialUnavailable。

        Args: provider。
        """
        path = CODEX_LEASE_PATH.format(id=provider)
        try:
            return await self._client().post(
                path, headers={SERVICE_KEY_HEADER: self._service_key}
            )
        except httpx.HTTPError as error:
            raise CredentialUnavailable("订阅账号的登录态此刻取不到") from error


class _TokenWire(BaseModel):
    """描述令牌响应 data 段的校验结构。"""

    model_config = ConfigDict(extra="ignore")

    access_token: str = Field(min_length=1)
    expires_at: dt.datetime
    account_id: str | None = None
    plan_type: str | None = None


class _Envelope(BaseModel):
    """描述统一响应信封的校验结构。"""

    model_config = ConfigDict(extra="ignore")

    data: object = None


def _leased(response: httpx.Response) -> LeasedToken:
    """将响应体解析为 LeasedToken；解析失败抛 CredentialUnavailable。

    Args: response。
    """
    try:
        response.raise_for_status()
        body: Any = response.json()
        wire = _TokenWire.model_validate(
            _Envelope.model_validate(cast("object", body)).data
        )
    except (httpx.HTTPError, ValidationError, ValueError) as error:
        raise CredentialUnavailable("订阅账号的登录态此刻取不到") from error
    return LeasedToken(
        access_token=wire.access_token,
        account_id=wire.account_id,
        plan_type=wire.plan_type,
        expires_at=wire.expires_at,
    )
