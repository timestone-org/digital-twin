"""验证统一认证客户端的连接池复用、关闭重建及容器装配契约。"""

import socket
import uuid

import httpx
from pydantic import SecretStr
from realtime_hub.app import _client_hooks
from realtime_hub.apps.channel.services import AuthClient
from realtime_hub.apps.channel.services.auth_client import CODES_PATH
from realtime_hub.container import build_container
from realtime_hub.settings import Settings

SERVICE_KEY = "k" * 32  # 测试用服务密钥
USER = uuid.UUID("0198f0c0-0000-7000-8000-0000000000d1")  # 测试用户标识


def _auth_transport() -> httpx.MockTransport:
    """按端点路径返回权限码目录或用户权限响应的传输层。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """按请求路径返回对应的成功信封。Args: request。"""
        if request.url.path == CODES_PATH:
            return httpx.Response(
                200, json={"data": {"codes": ["dashboard:view"]}}
            )
        return httpx.Response(
            200,
            json={
                "data": {
                    "permissions": ["dashboard:view"],
                    "is_active": True,
                }
            },
        )

    return httpx.MockTransport(handler)


def _auth_client() -> AuthClient:
    """构造挂载模拟传输层的认证客户端。"""
    return AuthClient(
        base_url="http://auth-test",
        service_key=SERVICE_KEY,
        timeout_s=1.0,
        transport=_auth_transport(),
    )


def _make_settings(*, app_instance: str) -> Settings:
    """构造用于容器装配验证的最小配置。Args: app_instance。"""
    secret = SecretStr("x" * 32)
    return Settings(
        app_instance=app_instance,
        edge_signing_secret=secret,
        edge_service_key=secret,
        jwt_secret=secret,
        db_host="postgres",
        db_user="realtime",
        db_password=secret,
        db_name="digitaltwin",
        redis_host="redis",
    )


async def test_two_handshakes_go_through_the_same_pool() -> None:
    """验证连续查询用户权限码时复用同一连接池。"""
    client = _auth_client()
    await client.codes_of(USER)
    pooled = client._client()
    await client.codes_of(USER)
    assert client._client() is pooled
    assert pooled.is_closed is False


async def test_two_catalog_reads_go_through_the_same_pool() -> None:
    """验证连续读取权限码目录时复用同一连接池。"""
    client = _auth_client()
    await client.known_codes()
    pooled = client._client()
    await client.known_codes()
    assert client._client() is pooled
    assert pooled.is_closed is False


async def test_catalog_and_user_codes_share_the_same_pool() -> None:
    """验证目录查询与用户权限查询共享同一 HTTP 连接池。"""
    client = _auth_client()
    assert await client.known_codes() == frozenset({"dashboard:view"})
    pooled = client._client()
    assert await client.codes_of(USER) == frozenset({"dashboard:view"})
    assert client._client() is pooled
    assert pooled.is_closed is False


async def test_closing_gives_the_pool_back() -> None:
    """验证关闭客户端后会关闭底层连接池。"""
    client = _auth_client()
    await client.codes_of(USER)
    pooled = client._client()
    await client.close()
    assert pooled.is_closed is True


async def test_close_before_any_request_is_safe() -> None:
    """验证尚未建立连接池时关闭客户端不会报错。"""
    client = _auth_client()
    await client.close()
    assert client._http is None


async def test_a_handshake_after_close_gets_a_fresh_pool() -> None:
    """验证关闭连接池后再次请求会获得可用新连接池。"""
    client = _auth_client()
    await client.codes_of(USER)
    pooled = client._client()
    await client.close()
    assert await client.codes_of(USER) == frozenset({"dashboard:view"})
    assert client._client() is not pooled


async def test_container_shares_auth_client_and_normalizes_replica() -> None:
    """验证容器共享单一认证客户端并规范化副本标识。"""
    named = build_container(_make_settings(app_instance="  hub-node-1  "))
    try:
        assert named.replica == "hub-node-1"
        assert named.journal._replica == "hub-node-1"
        assert named.registry._catalog is named.auth_client
        assert named.session._codes is named.auth_client
        hooks = _client_hooks(named)
        assert len(hooks) == 1
        assert hooks[0].name == "auth_client"
        assert hooks[0].shutdown_order == 20
        assert hooks[0].shutdown == named.auth_client.close
    finally:
        await named.auth_client.close()
        await named.pubsub.close()
        await named.cache.close()
        await named.database.dispose()

    blank = build_container(_make_settings(app_instance="   "))
    try:
        expected = socket.gethostname()
        assert blank.replica == expected
        assert blank.journal._replica == expected
    finally:
        await blank.auth_client.close()
        await blank.pubsub.close()
        await blank.cache.close()
        await blank.database.dispose()
