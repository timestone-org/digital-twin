"""验证权限码目录客户端的响应解析与不可用时的拒绝语义。"""

from collections.abc import Callable

import httpx
import pytest
from realtime_hub.apps.channel.errors import CodeCatalogUnavailable
from realtime_hub.apps.channel.services import AuthClient

BASE = "http://auth-test"  # 测试用 auth-server 基地址


def _catalog(
    handler: Callable[[httpx.Request], httpx.Response],
) -> AuthClient:
    """创建注入模拟传输层的认证客户端。Args: handler。"""
    return AuthClient(
        base_url=BASE,
        service_key="k" * 32,
        timeout_s=1.0,
        transport=httpx.MockTransport(handler),
    )


async def test_parses_the_envelope() -> None:
    """验证客户端能正确解析成功信封中的权限码集合。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """校验服务密钥并返回模拟权限码响应。Args: request。"""
        assert request.headers["X-Service-Key"] == "k" * 32
        return httpx.Response(200, json={"data": {"codes": ["a:b", "c:d"]}})

    assert await _catalog(handler).known_codes() == frozenset({"a:b", "c:d"})


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500, json={"data": {"codes": []}}),
        httpx.Response(200, json={"nope": 1}),
        httpx.Response(200, json={"data": {"codes": "not a list"}}),
        httpx.Response(200, text="not json"),
    ],
)
async def test_any_unusable_answer_fails_closed(
    response: httpx.Response,
) -> None:
    """验证异常或格式错误的响应会触发目录不可用异常。Args: response。"""
    with pytest.raises(CodeCatalogUnavailable):
        await _catalog(lambda _request: response).known_codes()


async def test_a_dead_auth_server_fails_closed() -> None:
    """验证连接 auth-server 失败时会触发目录不可用异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟连接被拒绝的传输错误。Args: _request。"""
        raise httpx.ConnectError("connection refused")

    with pytest.raises(CodeCatalogUnavailable):
        await _catalog(handler).known_codes()
