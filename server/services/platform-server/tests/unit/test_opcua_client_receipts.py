"""验证 opcua-server 节点解析、写值回执模型与异常统一抛出契约。"""

import json
import uuid

import httpx
import pytest
from pydantic import ValidationError

from platform_server.opcua import (
    RESOLVE_PATH,
    WRITE_PATH,
    NodeWrite,
    OpcuaCallFailed,
    OpcuaClient,
    ResolvedNode,
    WriteResult,
)

INSTANCE = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c1")  # 测试实例标识
NODE = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c2")  # 测试节点标识


def client_with_transport(transport: httpx.AsyncBaseTransport) -> OpcuaClient:
    """构造注入指定模拟传输层的 OPC UA 客户端。Args: transport。"""
    return OpcuaClient(
        base_url="http://opcua-test",
        service_key="k" * 32,
        timeout_s=1.0,
        transport=transport,
    )


def client_answering(data: object) -> OpcuaClient:
    """构造返回固定 data 载荷的客户端。Args: data。"""
    return client_with_transport(
        httpx.MockTransport(
            lambda _request: httpx.Response(200, json={"code": 0, "data": data})
        )
    )


async def test_resolve_and_write_parse_frozen_models_and_defaults() -> None:
    """验证节点解析与写值回执直接解析为不可变模型并保留默认值与请求头。"""
    calls: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """按请求路径返回精简回执载荷。Args: request。"""
        calls.append(request)
        if request.url.path == RESOLVE_PATH:
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "data": {"items": [{"id": str(NODE), "is_found": False}]},
                },
            )
        return httpx.Response(
            200,
            json={
                "code": 0,
                "data": {
                    "items": [{"id": str(NODE), "is_written": True, "value": 1}]
                },
            },
        )

    client = client_with_transport(httpx.MockTransport(respond))
    assert await client.resolve(instance_id=INSTANCE, node_ids=[]) == []
    assert await client.write(instance_id=INSTANCE, items=[]) == []
    assert calls == []

    resolved = await client.resolve(instance_id=INSTANCE, node_ids=[NODE])
    assert resolved == [ResolvedNode(id=NODE, is_found=False)]
    assert resolved[0].is_writable is False
    assert resolved[0].identifier is None
    frozen_field = "is_found"
    with pytest.raises(ValidationError):
        setattr(resolved[0], frozen_field, True)

    written = await client.write(
        instance_id=INSTANCE,
        items=[NodeWrite(id=NODE, value=1)],
        idempotency_key="idem-1",
    )
    assert written == [WriteResult(id=NODE, is_written=True, value=1)]
    assert written[0].error is None
    assert calls[1].url.path == WRITE_PATH
    assert calls[1].headers["idempotency-key"] == "idem-1"
    assert json.loads(calls[1].content) == {
        "instance_id": str(INSTANCE),
        "items": [{"id": str(NODE), "value": 1}],
    }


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


@pytest.mark.parametrize(
    "body",
    [
        {"code": 0},
        {"code": 0, "data": None},
        {"items": []},
        {"code": 50000, "data": {"items": []}},
    ],
    ids=["missing-data", "null-data", "reshaped", "nonzero-code"],
)
async def test_malformed_envelope_is_rejected_as_call_failure(
    body: dict[str, object],
) -> None:
    """验证缺载荷、空载荷或非零业务码的响应信封统一按回执失败拒绝。

    Args: body。
    """
    client = client_with_transport(
        httpx.MockTransport(lambda _request: httpx.Response(200, json=body))
    )
    with pytest.raises(OpcuaCallFailed, match="回执格式不对"):
        await client.resolve(instance_id=INSTANCE, node_ids=[NODE])


async def test_http_errors_and_timeouts_map_to_call_failure() -> None:
    """验证 HTTP 状态码错误、超时与非法 JSON 统一映射为调用失败异常。"""
    status_client = client_with_transport(
        httpx.MockTransport(lambda _request: httpx.Response(503))
    )
    with pytest.raises(OpcuaCallFailed, match="503"):
        await status_client.resolve(instance_id=INSTANCE, node_ids=[NODE])

    def raise_timeout(_request: httpx.Request) -> httpx.Response:
        """模拟请求超时。Args: _request。"""
        raise httpx.ReadTimeout("timeout")

    timeout_client = client_with_transport(httpx.MockTransport(raise_timeout))
    with pytest.raises(OpcuaCallFailed, match="超时"):
        await timeout_client.resolve(instance_id=INSTANCE, node_ids=[NODE])

    bad_json_client = client_with_transport(
        httpx.MockTransport(
            lambda _request: httpx.Response(200, content=b"not-json")
        )
    )
    with pytest.raises(OpcuaCallFailed, match="不可达"):
        await bad_json_client.resolve(instance_id=INSTANCE, node_ids=[NODE])
