"""验证 opcua-server 回执结构异常时统一抛出 OpcuaCallFailed。"""

import uuid

import httpx
import pytest

from platform_server.opcua import NodeWrite, OpcuaCallFailed, OpcuaClient

INSTANCE = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c1")  # 测试实例标识
NODE = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c2")  # 测试节点标识


def client_answering(data: object) -> OpcuaClient:
    """构造返回固定 data 载荷的客户端。Args: data。"""
    client = OpcuaClient(
        base_url="http://opcua-test", service_key="k" * 32, timeout_s=1.0
    )
    client._transport = httpx.MockTransport(
        lambda _request: httpx.Response(200, json={"code": 0, "data": data})
    )
    return client


async def test_a_write_receipt_missing_its_id_is_a_call_failure() -> None:
    """验证写入回执缺少节点标识时抛出调用失败异常。"""
    client = client_answering({"items": [{"is_written": True}]})
    with pytest.raises(OpcuaCallFailed):
        await client.write(
            instance_id=INSTANCE, items=[NodeWrite(id=NODE, value=1.0)]
        )


async def test_a_resolve_receipt_of_the_wrong_shape_is_a_call_failure() -> None:
    """验证解析回执字段格式非法时抛出调用失败异常。"""
    client = client_answering({"items": [{"id": "not-a-uuid"}]})
    with pytest.raises(OpcuaCallFailed):
        await client.resolve(instance_id=INSTANCE, node_ids=[NODE])
