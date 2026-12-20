"""验证外部 MCP 工具调用结果信封的合法性校验与失败字段透传契约。"""

import httpx
import pytest

from ai_assistant.upstream.mcp import McpClient, McpServer, McpUnavailable


@pytest.mark.parametrize(
    "envelope",
    [{}, {"result": None}, {"result": []}, {"result": "accepted"}],
)
async def test_invalid_rpc_result_is_unavailable(
    envelope: dict[str, object],
) -> None:
    """验证缺少合法结果对象的响应会判定为不可用。

    Args: envelope。
    """
    client = McpClient(timeout_s=1)
    client.use_transport(
        httpx.MockTransport(lambda _: httpx.Response(200, json=envelope))
    )
    try:
        with pytest.raises(McpUnavailable):
            await client.call_tool(
                McpServer(name="test", url="http://test.invalid/mcp"),
                None,
                "write",
                {},
            )
    finally:
        await client.close()


async def test_valid_rpc_result_preserves_actual_failure_fields() -> None:
    """验证合法结果对象会完整保留其中的实际失败字段。"""
    result = {"isError": True, "content": [{"type": "text", "text": "no"}]}
    client = McpClient(timeout_s=1)
    client.use_transport(
        httpx.MockTransport(
            lambda _: httpx.Response(200, json={"result": result})
        )
    )
    try:
        received = await client.call_tool(
            McpServer(name="test", url="http://test.invalid/mcp"),
            None,
            "write",
            {},
        )
        assert received == result
    finally:
        await client.close()
