"""验证 auth-server HTTP 客户端的连接池复用、关闭与重建契约。"""

import uuid

import httpx
from realtime_hub.apps.channel.services.code_catalog import CodeCatalog
from realtime_hub.apps.channel.services.user_codes import UserCodeSource

SERVICE_KEY = "k" * 32  # 测试用服务密钥
USER = uuid.UUID("0198f0c0-0000-7000-8000-0000000000d1")  # 测试用户标识


def ok_transport(body: object) -> httpx.MockTransport:
    """回固定应答的传输层。

    Args: body。
    """
    return httpx.MockTransport(
        lambda _request: httpx.Response(200, json={"data": body})
    )


def user_codes() -> UserCodeSource:
    """一个把传输层换成假件的权限码客户端。"""
    source = UserCodeSource(
        base_url="http://auth-test", service_key=SERVICE_KEY, timeout_s=1.0
    )
    source._transport = ok_transport(
        {"permissions": ["dashboard:view"], "is_active": True}
    )
    return source


def code_catalog() -> CodeCatalog:
    """一个把传输层换成假件的权限码目录客户端。"""
    catalog = CodeCatalog(
        base_url="http://auth-test", service_key=SERVICE_KEY, timeout_s=1.0
    )
    catalog._transport = ok_transport({"codes": ["dashboard:view"]})
    return catalog


async def test_two_handshakes_go_through_the_same_pool() -> None:
    """验证连续查询用户权限码时复用同一连接池。"""
    source = user_codes()
    await source.codes_of(USER)
    pooled = source._client()
    await source.codes_of(USER)
    assert source._client() is pooled
    assert pooled.is_closed is False


async def test_two_catalog_reads_go_through_the_same_pool() -> None:
    """验证连续读取权限码目录时复用同一连接池。"""
    catalog = code_catalog()
    await catalog.known_codes()
    pooled = catalog._client()
    await catalog.known_codes()
    assert catalog._client() is pooled
    assert pooled.is_closed is False


async def test_closing_gives_the_pool_back() -> None:
    """验证关闭客户端后会关闭底层连接池。"""
    source = user_codes()
    await source.codes_of(USER)
    pooled = source._client()
    await source.close()
    assert pooled.is_closed is True


async def test_a_handshake_after_close_gets_a_fresh_pool() -> None:
    """验证关闭连接池后再次请求会获得可用新连接池。"""
    source = user_codes()
    await source.codes_of(USER)
    pooled = source._client()
    await source.close()
    assert await source.codes_of(USER) == frozenset({"dashboard:view"})
    assert source._client() is not pooled
