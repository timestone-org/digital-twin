"""验证登录态探测对已登录、未登录与平台暂不可达的判定契约。"""

import datetime as dt
from typing import Any

import httpx
import pytest

from ai_assistant.llm.logins import PlatformLogins
from llmcore import CodexTokenClient


def _body() -> dict[str, Any]:
    """构造有效的令牌租用成功响应体。"""
    later = dt.datetime.now(dt.UTC) + dt.timedelta(minutes=30)
    return {
        "code": 0,
        "message": "ok",
        "trace_id": "t",
        "data": {
            "access_token": "at-1",
            "expires_at": later.isoformat(),
            "account_id": "acc-1",
        },
    }


def _logins(answer: httpx.Response | Exception) -> PlatformLogins:
    """构造返回固定响应或抛出指定异常的登录态探测客户端。

    Args: answer。
    """

    def handle(_request: httpx.Request) -> httpx.Response:
        """按预设返回 HTTP 响应或抛出异常。

        Args: _request。
        """
        if isinstance(answer, Exception):
            raise answer
        return answer

    client = CodexTokenClient(
        base_url="http://platform", service_key="k" * 32, timeout_s=1.0
    )
    client.use_transport(httpx.MockTransport(handle))
    return PlatformLogins(tokens=client)


async def test_a_lane_that_leases_a_token_reads_as_connected() -> None:
    """验证能成功租用令牌的路线判定为已连接。"""
    made = await _logins(httpx.Response(200, json=_body())).status("p1")
    assert made.is_connected is True


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(404, json={"code": 42408, "message": "x"}),
        httpx.Response(409, json={"code": 42411, "message": "x"}),
    ],
    ids=["never-logged-in", "reconnect-needed"],
)
async def test_a_lane_without_a_usable_login_reads_as_not_connected(
    answer: httpx.Response,
) -> None:
    """验证未登录或需要重连的响应判定为未连接。

    Args: answer。
    """
    made = await _logins(answer).status("p1")
    assert made.is_connected is False


async def test_a_platform_blip_does_not_turn_into_go_log_in_again() -> None:
    """验证平台连接异常时仍判定为已连接。"""
    made = await _logins(httpx.ConnectError("refused")).status("p1")
    assert made.is_connected is True
