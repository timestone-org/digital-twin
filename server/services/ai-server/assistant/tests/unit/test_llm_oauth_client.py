"""验证 OAuth 设备码申请、轮询、换票与刷新请求的契约与错误处理。"""

import base64
import json
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest

from ai_server.apps.llm_providers.errors import (
    LlmLoginRejected,
    LlmLoginUpstreamUnavailable,
)
from ai_server.apps.llm_providers.services import oauth_client
from ai_server.apps.llm_providers.services.oauth_client import (
    VERIFICATION_URI,
    DeviceCodeGrant,
    OAuthClient,
)


def _grant() -> DeviceCodeGrant:
    """构造测试用设备码授权对象。"""
    return DeviceCodeGrant(
        authorization_code="code-1", code_verifier="ver-from-server"
    )


START_BODY = {  # 设备码启动响应示例
    "device_auth_id": "deviceauth_abc123",
    "user_code": "D1DS-ER4CN",
    "interval": "5",
    "expires_at": "2099-01-01T00:00:00+00:00",
}
GRANT_BODY = {  # 设备码授权响应示例
    "authorization_code": "code-1",
    "code_challenge": "chal",
    "code_verifier": "ver-from-server",
}


def _client(handler: httpx.MockTransport) -> OAuthClient:
    """构造挂载指定模拟传输层的 OAuth 客户端。

    Args: handler。
    """
    return OAuthClient(httpx.AsyncClient(transport=handler))


def _replies(*bodies: tuple[int, dict[str, Any]]) -> httpx.MockTransport:
    """构造按顺序返回预设 JSON 响应的模拟传输层。

    Args: bodies。
    """
    calls = iter(bodies)

    def handle(_request: httpx.Request) -> httpx.Response:
        """返回下一条预设响应。

        Args: _request。
        """
        status, body = next(calls)
        return httpx.Response(status, json=body)

    return httpx.MockTransport(handle)


def _recorded(
    seen: list[httpx.Request], *bodies: tuple[int, dict[str, Any]]
) -> httpx.MockTransport:
    """构造记录请求并按顺序返回预设响应的模拟传输层。

    Args: seen, bodies。
    """
    calls = iter(bodies)

    def handle(request: httpx.Request) -> httpx.Response:
        """记录请求并返回下一条预设响应。

        Args: request。
        """
        seen.append(request)
        status, body = next(calls)
        return httpx.Response(status, json=body)

    return httpx.MockTransport(handle)


def _pending(code: str = "deviceauth_authorization_pending") -> dict[str, Any]:
    """构造授权等待错误响应体。

    Args: code。
    """
    return {
        "error": {"message": "Device authorization is pending.", "code": code}
    }


def _id_token(claims: dict[str, Any]) -> str:
    """构造携带指定载荷的未签名测试 JWT。

    Args: claims。
    """

    def part(body: dict[str, Any]) -> str:
        """将字典序列化为无填充 base64url 片段。

        Args: body。
        """
        raw = json.dumps(body).encode()
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()

    return f"{part({'alg': 'none'})}.{part(claims)}.sig"


async def test_the_device_code_hop_posts_json_not_a_form() -> None:
    """验证申请设备码使用 JSON 请求体携带 client_id。"""
    seen: list[httpx.Request] = []
    client = _client(_recorded(seen, (200, START_BODY)))
    await client.start_device_code()
    assert seen[0].headers["content-type"].startswith("application/json")
    assert json.loads(seen[0].content) == {
        "client_id": "app_EMoamEEZ73f0CkXaXp7hrann"
    }


async def test_a_start_reads_the_handle_the_interval_and_the_deadline() -> None:
    """验证申请设备码解析句柄、轮询间隔、剩余秒数与验证地址。"""
    client = _client(_replies((200, START_BODY)))
    started = await client.start_device_code()
    assert started.device_auth_id == "deviceauth_abc123"
    assert started.user_code == "D1DS-ER4CN"
    assert started.interval_s == 5
    assert started.expires_in_s > 0
    assert started.verification_uri == VERIFICATION_URI


async def test_a_start_without_a_handle_carries_the_upstream_reason() -> None:
    """验证申请设备码缺少句柄时抛出携带上游原因的拒绝错误。"""
    client = _client(
        _replies((200, {"error": {"message": "client_id 不对", "code": "x"}}))
    )
    with pytest.raises(LlmLoginRejected, match="client_id 不对"):
        await client.start_device_code()


async def test_the_poll_hop_sends_the_handle_and_the_user_code() -> None:
    """验证轮询请求同时携带 device_auth_id 与 user_code。"""
    seen: list[httpx.Request] = []
    client = _client(_recorded(seen, (200, GRANT_BODY)))
    await client.poll_device_code(
        device_auth_id="deviceauth_abc123", user_code="D1DS-ER4CN", interval_s=5
    )
    body = json.loads(seen[0].content)
    assert body["device_auth_id"] == "deviceauth_abc123"
    assert body["user_code"] == "D1DS-ER4CN"


async def test_a_403_means_still_waiting_not_a_failure() -> None:
    """验证轮询收到 403 时视为等待授权而非失败。"""
    client = _client(_replies((403, _pending())))
    polled = await client.poll_device_code(
        device_auth_id="d", user_code="u", interval_s=5
    )
    assert polled.grant is None


async def test_a_404_means_still_waiting_too() -> None:
    """验证轮询收到 404 时视为等待授权而非失败。"""
    client = _client(_replies((404, {})))
    polled = await client.poll_device_code(
        device_auth_id="d", user_code="u", interval_s=5
    )
    assert polled.grant is None


async def test_the_pending_code_in_the_body_also_counts() -> None:
    """验证响应体错误码表示等待授权时轮询返回未完成。"""
    client = _client(_replies((400, _pending())))
    polled = await client.poll_device_code(
        device_auth_id="d", user_code="u", interval_s=5
    )
    assert polled.grant is None


async def test_a_real_failure_is_rejected_with_the_upstream_words() -> None:
    """验证轮询遇到非等待错误时抛出携带上游提示的拒绝错误。"""
    client = _client(
        _replies((400, {"error": {"message": "已过期", "code": "expired"}}))
    )
    with pytest.raises(LlmLoginRejected, match="已过期"):
        await client.poll_device_code(
            device_auth_id="d", user_code="u", interval_s=5
        )


async def test_a_finished_poll_hands_back_the_servers_verifier() -> None:
    """验证轮询成功返回服务端下发的 code_verifier。"""
    client = _client(_replies((200, GRANT_BODY)))
    polled = await client.poll_device_code(
        device_auth_id="d", user_code="u", interval_s=5
    )
    assert polled.grant is not None
    assert polled.grant.code_verifier == "ver-from-server"


async def test_the_exchange_hop_posts_a_form_not_json() -> None:
    """验证换票请求使用表单格式提交授权参数。"""
    seen: list[httpx.Request] = []
    client = _client(
        _recorded(
            seen,
            (200, GRANT_BODY),
            (
                200,
                {
                    "access_token": "at-1",
                    "refresh_token": "rt-1",
                    "expires_in": 3600,
                },
            ),
        )
    )
    polled = await client.poll_device_code(
        device_auth_id="d", user_code="u", interval_s=5
    )
    assert polled.grant is not None
    await client.exchange_code(polled.grant)
    assert (
        seen[1]
        .headers["content-type"]
        .startswith("application/x-www-form-urlencoded")
    )
    assert b"code_verifier=ver-from-server" in seen[1].content


async def test_an_exchange_reads_the_account_out_of_the_id_token() -> None:
    """验证换票结果能从 id_token 中提取账号与套餐信息。"""
    id_token = _id_token(
        {
            "https://api.openai.com/auth": {
                "chatgpt_account_id": "acc-9",
                "chatgpt_plan_type": "pro",
            }
        }
    )
    client = _client(
        _replies(
            (
                200,
                {
                    "access_token": "at-1",
                    "refresh_token": "rt-1",
                    "expires_in": 3600,
                    "id_token": id_token,
                },
            )
        )
    )
    bundle = await client.exchange_code(
        _grant(),
    )
    assert bundle.account_id == "acc-9"
    assert bundle.plan_type == "pro"


async def test_a_token_without_a_lifetime_is_rejected() -> None:
    """验证缺少有效期的令牌响应被拒绝。"""
    client = _client(
        _replies((200, {"access_token": "at-1", "refresh_token": "rt-1"}))
    )
    with pytest.raises(LlmLoginRejected):
        await client.exchange_code(_grant())


async def test_a_refresh_keeps_the_old_refresh_token() -> None:
    """验证刷新响应未返回新刷新令牌时沿用旧令牌。"""
    client = _client(
        _replies((200, {"access_token": "at-2", "expires_in": 3600}))
    )
    bundle = await client.refresh("rt-1")
    assert bundle.access_token == "at-2"
    assert bundle.refresh_token == "rt-1"


async def test_an_unreadable_id_token_does_not_fail_the_login() -> None:
    """验证无法解析的 id_token 不导致换票失败。"""
    client = _client(
        _replies(
            (
                200,
                {
                    "access_token": "at-1",
                    "refresh_token": "rt-1",
                    "expires_in": 3600,
                    "id_token": "这不是一个 JWT",
                },
            )
        )
    )
    bundle = await client.exchange_code(_grant())
    assert bundle.account_id is None


async def test_an_id_token_without_our_namespace_yields_no_account() -> None:
    """验证缺少目标命名空间声明的 id_token 不产出账号字段。"""
    client = _client(
        _replies(
            (
                200,
                {
                    "access_token": "at-1",
                    "refresh_token": "rt-1",
                    "expires_in": 3600,
                    "id_token": _id_token({"sub": "u-1"}),
                },
            )
        )
    )
    bundle = await client.exchange_code(_grant())
    assert bundle.plan_type is None


@pytest.mark.parametrize(
    ("status", "message"),
    [
        (429, "登录服务当前请求过多，请稍后重试"),
        (500, "登录服务暂时不可用，请稍后重试"),
        (503, "登录服务暂时不可用，请稍后重试"),
    ],
)
@pytest.mark.parametrize(
    "call",
    [
        OAuthClient.start_device_code,
        lambda client: client.poll_device_code(
            device_auth_id="device", user_code="user-code", interval_s=5
        ),
        lambda client: client.exchange_code(_grant()),
        lambda client: client.refresh("test-refresh"),
    ],
    ids=["start", "poll", "exchange", "refresh"],
)
async def test_a_transient_response_is_not_authorization_rejection(
    status: int,
    message: str,
    call: Callable[[OAuthClient], Awaitable[object]],
) -> None:
    """验证限流及服务端错误映射为上游暂不可用而非授权拒绝。

    Args: status, message, call。
    """
    seen: list[httpx.Request] = []
    body = {"error": {"code": "invalid_grant", "message": "隔离供应商响应"}}
    client = _client(_recorded(seen, (status, body)))
    with pytest.raises(LlmLoginUpstreamUnavailable, match=message):
        await call(client)
    assert len(seen) == 1


async def test_a_non_json_server_error_is_unavailable() -> None:
    """验证非 JSON 服务端错误映射为上游暂不可用。"""

    def html(_request: httpx.Request) -> httpx.Response:
        """返回 HTML 错误页响应。

        Args: _request。
        """
        return httpx.Response(502, text="<html>反代暂不可用</html>")

    client = _client(httpx.MockTransport(html))
    with pytest.raises(LlmLoginUpstreamUnavailable):
        await client.start_device_code()


async def test_rejected_refresh_keeps_the_oauth_reason() -> None:
    """验证刷新被拒绝时保留上游 OAuth 错误原因。"""
    body = {"error": {"code": "invalid_grant", "message": "授权已撤销"}}
    client = _client(_replies((400, body)))
    with pytest.raises(LlmLoginRejected, match="授权已撤销"):
        await client.refresh("test-refresh")


async def test_a_dead_endpoint_is_unavailable_not_rejected() -> None:
    """验证申请设备码遇到连接失败时映射为上游暂不可用。"""

    def blow_up(_request: httpx.Request) -> httpx.Response:
        """模拟连接被拒绝异常。

        Args: _request。
        """
        raise httpx.ConnectError("connection refused")

    client = _client(httpx.MockTransport(blow_up))
    with pytest.raises(LlmLoginUpstreamUnavailable):
        await client.start_device_code()


async def test_a_dead_endpoint_on_the_poll_hop_is_unavailable_too() -> None:
    """验证轮询设备码遇到连接失败时映射为上游暂不可用。"""

    def blow_up(_request: httpx.Request) -> httpx.Response:
        """模拟连接被拒绝异常。

        Args: _request。
        """
        raise httpx.ConnectError("connection refused")

    client = _client(httpx.MockTransport(blow_up))
    with pytest.raises(LlmLoginUpstreamUnavailable):
        await client.poll_device_code(
            device_auth_id="d", user_code="u", interval_s=5
        )


async def test_a_missing_deadline_falls_back_to_a_usable_window() -> None:
    """验证响应缺少过期时刻时回退到可用有效窗口。"""
    client = _client(_replies((200, {"device_auth_id": "d", "user_code": "u"})))
    started = await client.start_device_code()
    assert started.expires_in_s > 0


async def test_a_garbled_deadline_falls_back_too() -> None:
    """验证过期时刻与轮询间隔格式非法时回退到默认值。"""
    client = _client(
        _replies(
            (200, {**START_BODY, "expires_at": "不是时间", "interval": "x"})
        )
    )
    started = await client.start_device_code()
    assert started.expires_in_s > 0
    assert started.interval_s == 5


async def test_poll_success_without_grant_fields_is_rejected() -> None:
    """验证轮询成功响应缺少必需授权字段时抛出拒绝错误。"""
    client = _client(_replies((200, {"authorization_code": "only-code"})))
    with pytest.raises(LlmLoginRejected, match="可用的授权"):
        await client.poll_device_code(
            device_auth_id="d", user_code="u", interval_s=5
        )


async def test_non_json_and_flat_error_bodies_fall_back_to_default_reason() -> (
    None
):
    """验证非 JSON 或扁平错误体回退到默认拒绝提示。"""

    def non_json(_request: httpx.Request) -> httpx.Response:
        """返回纯文本错误响应。

        Args: _request。
        """
        return httpx.Response(400, text="plain error")

    with pytest.raises(LlmLoginRejected, match="重新开始"):
        await _client(httpx.MockTransport(non_json)).poll_device_code(
            device_auth_id="d", user_code="u", interval_s=5
        )

    flat = _client(_replies((400, {"error": "flat-string"})))
    with pytest.raises(LlmLoginRejected, match="重新开始"):
        await flat.exchange_code(_grant())


async def test_bundle_without_access_token_is_rejected() -> None:
    """验证换票响应缺少访问令牌时抛出拒绝错误。"""
    client = _client(_replies((200, {"refresh_token": "rt-1"})))
    with pytest.raises(LlmLoginRejected, match="可用的令牌"):
        await client.exchange_code(_grant())


async def test_corrupt_jwt_payload_does_not_fail_exchange(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 id_token 载荷解码异常时不导致换票失败。

    Args: monkeypatch。
    """

    def broken(_token: str) -> dict[str, Any]:
        """模拟 JWT 解码抛出异常。

        Args: _token。
        """
        raise ValueError("bad jwt")

    monkeypatch.setattr(oauth_client, "decode_jwt_claims", broken)
    client = _client(
        _replies(
            (
                200,
                {
                    "access_token": "at-1",
                    "refresh_token": "rt-1",
                    "expires_in": 3600,
                    "id_token": "a.b.c",
                },
            )
        )
    )
    bundle = await client.exchange_code(_grant())
    assert bundle.account_id is None
    assert bundle.plan_type is None
