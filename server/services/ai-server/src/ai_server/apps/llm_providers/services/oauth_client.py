"""上游 OAuth 认证端点的设备码登录与令牌刷新客户端。"""

import datetime as dt
from dataclasses import dataclass
from http import HTTPStatus
from typing import Any, cast

import httpx
from langchain_openai.chatgpt_oauth import (
    CHATGPT_CLIENT_ID,
    CHATGPT_DEVICE_CODE_URL,
    CHATGPT_DEVICE_REDIRECT_URI,
    CHATGPT_DEVICE_TOKEN_URL,
    CHATGPT_TOKEN_URL,
    DEFAULT_SCOPE,
    decode_jwt_claims,
)

from ai_server.apps.llm_providers.errors import (
    LlmLoginRejected,
    LlmLoginUpstreamUnavailable,
)
from ai_server.apps.llm_providers.services.tokens import (
    CLAIMS_NAMESPACE,
    TokenBundle,
)

HTTP_TIMEOUT_S = 10.0  # 单次上游请求超时时间（秒）
DEFAULT_POLL_INTERVAL_S = 5  # 默认轮询间隔（秒）
DEFAULT_EXPIRES_IN_S = 900  # 默认设备码有效期（秒）
# 用户在浏览器中打开的设备授权页地址
VERIFICATION_URI = "https://auth.openai.com/codex/device"
_PENDING_STATUSES = frozenset({403, 404})  # 等待用户确认的状态码
_PENDING_CODE = "deviceauth_authorization_pending"  # 等待确认错误码
_HEADERS = {"Accept": "application/json"}  # 上游请求默认头


@dataclass(frozen=True)
class DeviceCodeStart:
    """设备码登录发起后返回的信息。"""

    device_auth_id: str  # 设备授权会话标识
    user_code: str
    verification_uri: str
    interval_s: int
    expires_in_s: int


@dataclass(frozen=True)
class DeviceCodeGrant:
    """轮询成功后获得的授权凭据。"""

    authorization_code: str
    code_verifier: str


@dataclass(frozen=True)
class DeviceCodePoll:
    """单次设备码轮询结果。"""

    grant: DeviceCodeGrant | None
    interval_s: int


class OAuthClient:
    """调用上游 OAuth 端点的异步客户端。"""

    def __init__(self, client: httpx.AsyncClient) -> None:
        """初始化客户端。Args: client。"""
        self._client = client

    async def start_device_code(self) -> DeviceCodeStart:
        """向认证服务申请设备码与用户校验码。"""
        body = await self._posted(
            CHATGPT_DEVICE_CODE_URL,
            {"client_id": CHATGPT_CLIENT_ID},
            is_form=False,
        )
        start = _read_start(body)
        if start is None:
            raise LlmLoginRejected(_why(body, "上游没给出可用的用户码"))
        return start

    async def poll_device_code(
        self, *, device_auth_id: str, user_code: str, interval_s: int
    ) -> DeviceCodePoll:
        """轮询用户是否完成设备授权。

        Args: device_auth_id, user_code, interval_s。
        """
        response = await self._send(
            CHATGPT_DEVICE_TOKEN_URL,
            {
                "client_id": CHATGPT_CLIENT_ID,
                "device_auth_id": device_auth_id,
                "user_code": user_code,
            },
            is_form=False,
        )
        body = _read_body(response)
        if response.is_success:
            grant = _read_grant(body)
            if grant is None:
                raise LlmLoginRejected(_why(body, "上游没给出可用的授权"))
            return DeviceCodePoll(grant=grant, interval_s=interval_s)
        if _is_pending(response.status_code, body):
            return DeviceCodePoll(grant=None, interval_s=interval_s)
        raise LlmLoginRejected(_why(body, "登录没有完成，请重新开始"))

    async def exchange_code(self, grant: DeviceCodeGrant) -> TokenBundle:
        """使用授权码换取令牌包。Args: grant。"""
        body = await self._posted(
            CHATGPT_TOKEN_URL,
            {
                "grant_type": "authorization_code",
                "code": grant.authorization_code,
                "redirect_uri": CHATGPT_DEVICE_REDIRECT_URI,
                "client_id": CHATGPT_CLIENT_ID,
                "code_verifier": grant.code_verifier,
            },
            is_form=True,
        )
        return _bundle_of(body, fallback_refresh=None)

    async def refresh(
        self,
        refresh_token: str,
        *,
        fallback_bundle: TokenBundle | None = None,
    ) -> TokenBundle:
        """使用刷新令牌获取新令牌包。

        Args: refresh_token, fallback_bundle。
        """
        body = await self._posted(
            CHATGPT_TOKEN_URL,
            {
                "grant_type": "refresh_token",
                "client_id": CHATGPT_CLIENT_ID,
                "refresh_token": refresh_token,
                "scope": DEFAULT_SCOPE,
            },
            is_form=True,
        )
        refreshed = _bundle_of(body, fallback_refresh=refresh_token)
        if fallback_bundle is None:
            return refreshed
        return refreshed.preserving_identity(fallback_bundle)

    async def _send(
        self, url: str, body: dict[str, str], *, is_form: bool
    ) -> httpx.Response:
        """发送上游认证请求并转换传输异常。Args: url, body, is_form。"""
        try:
            response = await self._client.post(
                url,
                data=body if is_form else None,
                json=None if is_form else body,
                headers=_HEADERS,
                timeout=HTTP_TIMEOUT_S,
            )
        except httpx.HTTPError as error:
            raise LlmLoginUpstreamUnavailable("登录服务此刻连不上") from error
        if response.status_code == HTTPStatus.TOO_MANY_REQUESTS:
            raise LlmLoginUpstreamUnavailable(
                "登录服务当前请求过多，请稍后重试"
            )
        if response.is_server_error:
            raise LlmLoginUpstreamUnavailable("登录服务暂时不可用，请稍后重试")
        return response

    async def _posted(
        self, url: str, body: dict[str, str], *, is_form: bool
    ) -> dict[str, Any]:
        """发送请求并返回成功响应体。Args: url, body, is_form。"""
        response = await self._send(url, body, is_form=is_form)
        read = _read_body(response)
        if response.is_success:
            return read
        raise LlmLoginRejected(_why(read, "登录没有完成，请重新开始"))


def _read_body(response: httpx.Response) -> dict[str, Any]:
    """解析响应体对象，失败时返回空字典。Args: response。"""
    try:
        body: Any = response.json()
    except ValueError:
        return {}
    return cast("dict[str, Any]", body) if isinstance(body, dict) else {}


def _error_of(body: dict[str, Any]) -> dict[str, Any]:
    """提取上游响应中的嵌套错误对象。Args: body。"""
    nested = body.get("error")
    if isinstance(nested, dict):
        return cast("dict[str, Any]", nested)
    return {}


def _is_pending(status: int, body: dict[str, Any]) -> bool:
    """判断上游响应是否表示仍在等待用户授权。Args: status, body。"""
    if status in _PENDING_STATUSES:
        return True
    return _error_of(body).get("code") == _PENDING_CODE


def _why(body: dict[str, Any], fallback: str) -> str:
    """结合默认文案与上游错误信息生成提示。Args: body, fallback。"""
    said = _error_of(body).get("message")
    return f"{fallback}：{said}" if isinstance(said, str) and said else fallback


def _read_start(body: dict[str, Any]) -> DeviceCodeStart | None:
    """解析设备码发起响应。Args: body。"""
    device_auth_id = body.get("device_auth_id")
    user_code = body.get("user_code")
    if not (isinstance(device_auth_id, str) and isinstance(user_code, str)):
        return None
    return DeviceCodeStart(
        device_auth_id=device_auth_id,
        user_code=user_code,
        verification_uri=VERIFICATION_URI,
        interval_s=_int_or(body.get("interval"), DEFAULT_POLL_INTERVAL_S),
        expires_in_s=_expires_in(body.get("expires_at")),
    )


def _read_grant(body: dict[str, Any]) -> DeviceCodeGrant | None:
    """解析设备码授权响应。Args: body。"""
    code = body.get("authorization_code")
    verifier = body.get("code_verifier")
    if not (isinstance(code, str) and isinstance(verifier, str)):
        return None
    return DeviceCodeGrant(authorization_code=code, code_verifier=verifier)


def _expires_in(given: object) -> int:
    """计算距离绝对过期时刻的剩余秒数。Args: given。"""
    if not isinstance(given, str):
        return DEFAULT_EXPIRES_IN_S
    try:
        deadline = dt.datetime.fromisoformat(given)
    except ValueError:
        return DEFAULT_EXPIRES_IN_S
    return max(int((deadline - dt.datetime.now(dt.UTC)).total_seconds()), 0)


def _bundle_of(
    body: dict[str, Any], *, fallback_refresh: str | None
) -> TokenBundle:
    """从令牌响应体构建令牌包。Args: body, fallback_refresh。"""
    access = body.get("access_token")
    refresh = body.get("refresh_token") or fallback_refresh
    if not (isinstance(access, str) and isinstance(refresh, str)):
        raise LlmLoginRejected(_why(body, "上游没给出可用的令牌，请重新登录"))
    expires_in = _int_or(body.get("expires_in"), 0)
    if expires_in <= 0:
        raise LlmLoginRejected("上游给的令牌没有有效期，请重新登录")
    raw_id_token = body.get("id_token")
    id_token = (
        raw_id_token if isinstance(raw_id_token, str) and raw_id_token else None
    )
    claims = _claims_of(id_token)
    return TokenBundle(
        access_token=access,
        refresh_token=refresh,
        expires_at=dt.datetime.now(dt.UTC) + dt.timedelta(seconds=expires_in),
        id_token=id_token,
        account_id=claims.get("chatgpt_account_id"),
        plan_type=claims.get("chatgpt_plan_type"),
    )


def _claims_of(id_token: str | None) -> dict[str, str]:
    """提取身份令牌中的自定义账号声明。Args: id_token。"""
    if id_token is None:
        return {}
    try:
        claims: dict[str, Any] = decode_jwt_claims(id_token)
    except (ValueError, TypeError):
        return {}
    scoped = claims.get(CLAIMS_NAMESPACE)
    if not isinstance(scoped, dict):
        return {}
    fields = cast("dict[str, Any]", scoped)
    return {
        key: value for key, value in fields.items() if isinstance(value, str)
    }


def _int_or(given: object, fallback: int) -> int:
    """将值转换为整数，失败时返回默认值。Args: given, fallback。"""
    try:
        return int(str(given))
    except (TypeError, ValueError):
        return fallback
