"""验证用户权限回查客户端的请求契约、解析规则与故障关闭行为。"""

import uuid

import httpx
import pytest
from realtime_hub.apps.channel.errors import UserCodesUnavailable
from realtime_hub.apps.channel.services import UserCodeSource
from realtime_hub.apps.channel.services.user_codes import AccountUnusable

BASE = "http://auth-test"  # 测试认证服务基地址
USER = uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa6")  # 测试用户标识


def _source(handler: object) -> UserCodeSource:
    """构造使用指定模拟响应处理器的权限回查客户端。Args: handler。"""
    source = UserCodeSource(base_url=BASE, service_key="k" * 32, timeout_s=1.0)
    source._transport = httpx.MockTransport(handler)  # type: ignore[attr-defined]  # 测试注入
    return source


async def test_asks_the_internal_endpoint_with_the_service_key() -> None:
    """验证回查请求携带服务密钥并访问用户权限内部接口。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """校验请求并模拟返回正常权限列表。Args: request。"""
        assert request.url.path == f"/internal/v1/users/{USER}/permissions"
        assert request.headers["X-Service-Key"] == "k" * 32
        return httpx.Response(
            200, json={"data": {"permissions": ["a:b"], "is_active": True}}
        )

    assert await _source(handler).codes_of(USER) == frozenset({"a:b"})


async def test_takes_the_merged_codes_not_just_the_role_ones() -> None:
    """验证客户端采用合并后的完整权限码集合。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟返回同时含角色与直接授权的权限响应。Args: _request。"""
        return httpx.Response(
            200,
            json={
                "data": {
                    "permissions": ["a:b", "c:d"],
                    "is_active": True,
                    "role_permissions": ["a:b"],
                    "direct_permissions": ["c:d"],
                }
            },
        )

    assert await _source(handler).codes_of(USER) == frozenset({"a:b", "c:d"})


async def test_a_user_with_no_codes_is_an_empty_set_not_an_error() -> None:
    """验证无权限用户正常返回空集合而不报错。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟返回空权限列表。Args: _request。"""
        return httpx.Response(
            200, json={"data": {"permissions": [], "is_active": True}}
        )

    assert await _source(handler).codes_of(USER) == frozenset()


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(404, json={"data": {"permissions": []}}),
        httpx.Response(500, json={"data": {"permissions": []}}),
        httpx.Response(200, json={"nope": 1}),
        httpx.Response(200, json={"data": {"permissions": "not a list"}}),
        httpx.Response(200, text="not json"),
    ],
)
async def test_any_unusable_answer_fails_closed(
    response: httpx.Response,
) -> None:
    """验证异常状态或畸形响应均抛出不可用异常。Args: response。"""
    with pytest.raises(UserCodesUnavailable):
        await _source(lambda _request: response).codes_of(USER)


async def test_a_dead_auth_server_fails_closed() -> None:
    """验证认证服务连接失败时抛出不可用异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟连接被拒绝错误。Args: _request。"""
        raise httpx.ConnectError("connection refused")

    with pytest.raises(UserCodesUnavailable):
        await _source(handler).codes_of(USER)


async def test_a_deactivated_account_is_refused_not_retried() -> None:
    """验证停用账号触发不可用账号异常而非重试异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟返回停用账号响应。Args: _request。"""
        return httpx.Response(
            200, json={"data": {"permissions": ["a:b"], "is_active": False}}
        )

    with pytest.raises(AccountUnusable):
        await _source(handler).codes_of(USER)


async def test_a_deleted_account_is_refused_not_retried() -> None:
    """验证已删除账号触发不可用账号异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟返回带缺失标记头的 404 响应。Args: _request。"""
        return httpx.Response(404, headers={"X-Auth-User-Lookup": "miss"})

    with pytest.raises(AccountUnusable):
        await _source(handler).codes_of(USER)


async def test_a_bare_route_404_still_fails_closed() -> None:
    """验证普通路由 404 视为上游不可用而非账号失效。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟返回不带缺失标记头的 404 响应。Args: _request。"""
        return httpx.Response(404)

    with pytest.raises(UserCodesUnavailable):
        await _source(handler).codes_of(USER)
