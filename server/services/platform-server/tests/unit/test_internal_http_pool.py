"""验证内部 HTTP 客户端的连接复用、关闭回收与关闭后重建行为。"""

import uuid

import httpx

from platform_server.opcua import OpcuaClient
from platform_server.realtime import RealtimeClient

SERVICE_KEY = "k" * 32  # 测试用服务密钥
TOPIC = "dashboard:0198f0c0-0000-7000-8000-0000000000a1"  # 测试订阅主题
INSTANCE = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c1")  # 测试实例标识
NODE = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c2")  # 测试节点标识


def ok_transport(body: object) -> httpx.MockTransport:
    """构造返回固定数据响应的模拟传输层。Args: body。"""
    return httpx.MockTransport(
        lambda _request: httpx.Response(200, json={"data": body})
    )


def realtime_client() -> RealtimeClient:
    """构造使用模拟传输层的实时推送客户端。"""
    return RealtimeClient(
        base_url="http://realtime-test",
        service_key=SERVICE_KEY,
        timeout_s=1.0,
        transport=ok_transport({}),
    )


def opcua_client() -> OpcuaClient:
    """构造使用模拟传输层的 OPC UA 客户端。"""
    return OpcuaClient(
        base_url="http://opcua-test",
        service_key=SERVICE_KEY,
        timeout_s=1.0,
        transport=ok_transport({"items": []}),
    )


async def test_two_pushes_go_through_the_same_pool() -> None:
    """验证连续两次推送复用同一连接实例。"""
    client = realtime_client()
    await client.publish(topic=TOPIC, items=[])
    pooled = client._client()
    await client.publish(topic=TOPIC, items=[])
    assert client._client() is pooled
    assert pooled.is_closed is False


async def test_two_resolves_go_through_the_same_pool() -> None:
    """验证连续两次解析复用同一连接实例。"""
    client = opcua_client()
    await client.resolve(instance_id=INSTANCE, node_ids=[NODE])
    pooled = client._client()
    await client.resolve(instance_id=INSTANCE, node_ids=[NODE])
    assert client._client() is pooled
    assert pooled.is_closed is False


async def test_closing_gives_the_pool_back() -> None:
    """验证关闭客户端后会释放当前连接实例。"""
    client = realtime_client()
    await client.publish(topic=TOPIC, items=[])
    pooled = client._client()
    await client.close()
    assert pooled.is_closed is True


async def test_a_call_after_close_gets_a_fresh_pool() -> None:
    """验证客户端关闭后再次调用会创建新的连接实例。"""
    client = realtime_client()
    await client.publish(topic=TOPIC, items=[])
    pooled = client._client()
    await client.close()
    assert await client.publish(topic=TOPIC, items=[]) is True
    assert client._client() is not pooled


async def test_opcua_call_after_close_gets_a_fresh_pool() -> None:
    """验证 OPC UA 客户端关闭后再次调用会创建新的连接实例。"""
    client = opcua_client()
    assert await client.resolve(instance_id=INSTANCE, node_ids=[NODE]) == []
    pooled = client._client()
    await client.close()
    assert pooled.is_closed is True
    assert await client.resolve(instance_id=INSTANCE, node_ids=[NODE]) == []
    assert client._client() is not pooled
