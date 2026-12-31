"""验证订阅令牌客户端的请求路径、错误分类与敏感信息脱敏契约。"""

import datetime as dt
from typing import Any

import httpx
import pytest

from llmcore import (
    CODEX_LEASE_PATH,
    CodexTokenClient,
    CredentialNotConnected,
    CredentialUnavailable,
)

KEY = "k" * 32  # 测试服务密钥
SECRET = "at-super-secret"  # 测试访问令牌


def _body() -> dict[str, Any]:
    """构造测试用的令牌接口成功响应体。"""
    later = dt.datetime.now(dt.UTC) + dt.timedelta(minutes=30)
    return {
        "code": 0,
        "message": "ok",
        "trace_id": "t",
        "data": {
            "access_token": SECRET,
            "expires_at": later.isoformat(),
            "account_id": "acc-1",
            "plan_type": "pro",
        },
    }


class _Upstream:
    """记录请求并返回固定应答的测试上游。"""

    def __init__(self, answer: httpx.Response | Exception) -> None:
        """初始化固定响应或异常。

        Args: answer。
        """
        self.answer = answer
        self.requests: list[httpx.Request] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        """记录请求并返回预设响应或异常。

        Args: request。
        """
        self.requests.append(request)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer

    def transport(self) -> httpx.MockTransport:
        """构造绑定到当前测试上游的模拟传输层。"""
        return httpx.MockTransport(self.handle)


def _client(upstream: _Upstream) -> CodexTokenClient:
    """构造使用测试上游传输层的令牌客户端。

    Args: upstream。
    """
    made = CodexTokenClient(
        base_url="http://platform", service_key=KEY, timeout_s=2.0
    )
    made.use_transport(upstream.transport())
    return made


async def test_it_posts_to_the_credential_path_with_the_service_key() -> None:
    """验证请求携带服务密钥并以 POST 访问规定令牌路径。"""
    upstream = _Upstream(httpx.Response(200, json=_body()))
    token = await _client(upstream).usable("p1")
    request = upstream.requests[0]
    assert request.method == "POST"
    assert request.url.path == CODEX_LEASE_PATH.format(id="p1")
    assert request.headers["X-Service-Key"] == KEY
    assert token.access_token == SECRET
    assert token.account_id == "acc-1"
    assert token.plan_type == "pro"


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(404, json={"code": 42408, "message": "x"}),
        httpx.Response(409, json={"code": 42409, "message": "x"}),
    ],
    ids=["never-logged-in", "refresh-rejected"],
)
async def test_a_lane_without_a_login_is_its_own_class(
    answer: httpx.Response,
) -> None:
    """验证未登录或续期被拒响应映射为独立未连接异常。

    Args: answer。
    """
    with pytest.raises(CredentialNotConnected):
        await _client(_Upstream(answer)).usable("p1")


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(503, json={"code": 52401, "message": "x"}),
        httpx.Response(200, content=b"not json"),
        httpx.Response(200, json={"code": 0, "data": {"nope": 1}}),
        httpx.ConnectError("refused"),
    ],
    ids=["disabled", "not-json", "malformed", "unreachable"],
)
async def test_any_other_failure_is_one_named_error(
    answer: httpx.Response | Exception,
) -> None:
    """验证其余上游故障统一映射为凭据不可用异常。

    Args: answer。
    """
    with pytest.raises(CredentialUnavailable):
        await _client(_Upstream(answer)).usable("p1")


async def test_the_token_never_shows_up_in_the_failure_text() -> None:
    """验证失败异常文本不包含上游响应中的令牌原文。"""
    upstream = _Upstream(httpx.Response(500, json=_body()))
    with pytest.raises(CredentialUnavailable) as raised:
        await _client(upstream).usable("p1")
    assert SECRET not in str(raised.value)


async def test_token_client_reuses_http_client_and_closes_idempotently() -> (
    None
):
    """验证令牌客户端跨多次领取复用连接池且关闭操作幂等。"""
    upstream = _Upstream(httpx.Response(200, json=_body()))
    client = _client(upstream)
    await client.aclose()
    await client.usable("p1")
    first_http = client._http
    assert first_http is not None
    await client.usable("p1")
    assert client._http is first_http

    await client.aclose()
    assert first_http.is_closed
    assert client._http is None
    await client.aclose()

    client.use_transport(upstream.transport())
    await client.usable("p1")
    assert client._http is not None
    assert client._http is not first_http
    await client.aclose()
