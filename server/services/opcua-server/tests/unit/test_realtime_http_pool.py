"""验证实时推送客户端连接池的复用、关闭与关闭后重建行为。"""

import uuid

import httpx

from opcua_server.apps.instance.services.realtime import RealtimeClient

SERVICE_KEY = "k" * 32  # 测试服务密钥
INSTANCE = uuid.UUID("0198f0c0-0000-7000-8000-0000000000e1")  # 测试实例 ID


def ok_transport() -> httpx.MockTransport:
    """返回固定成功响应的模拟传输层。"""
    return httpx.MockTransport(
        lambda _request: httpx.Response(200, json={"data": {}})
    )


def build_client() -> RealtimeClient:
    """构造注入模拟传输层的实时推送客户端。"""
    client = RealtimeClient(
        base_url="http://realtime-test",
        service_key=SERVICE_KEY,
        timeout_s=1.0,
    )
    client._transport = ok_transport()
    return client


async def test_two_pushes_go_through_the_same_pool() -> None:
    """验证连续推送复用同一连接池且保持打开状态。"""
    client = build_client()
    await client.publish(INSTANCE, [])
    pooled = client._client()
    await client.publish(INSTANCE, [])
    assert client._client() is pooled
    assert pooled.is_closed is False


async def test_closing_gives_the_pool_back() -> None:
    """验证关闭客户端会同步关闭底层连接池。"""
    client = build_client()
    await client.publish(INSTANCE, [])
    pooled = client._client()
    await client.close()
    assert pooled.is_closed is True


async def test_a_push_after_close_gets_a_fresh_pool() -> None:
    """验证关闭后再次推送会创建新连接池并正常完成发送。"""
    client = build_client()
    await client.publish(INSTANCE, [])
    pooled = client._client()
    await client.close()
    assert await client.publish(INSTANCE, []) is True
    assert client._client() is not pooled
