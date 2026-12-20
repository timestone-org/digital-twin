"""验证知识库客户端的错误语义映射、窗口参数传递与身份头转发契约。"""

import uuid

import httpx
import pytest

from ai_assistant.upstream import KnowledgeClient, KnowledgeUnavailable
from lib.errors import AppError


def _client(status: int, body: dict[str, object]) -> KnowledgeClient:
    """构造返回固定状态码与响应体的测试客户端。Args: status, body。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回预设状态码与 JSON 响应体。Args: _request。"""
        return httpx.Response(status, json=body)

    client = KnowledgeClient(base_url="http://knowledge.test", timeout_s=5)
    client.use_transport(httpx.MockTransport(handler))
    return client


async def test_a_missing_base_says_so_instead_of_sounding_down() -> None:
    """验证知识库不存在时保留 404 状态与上游错误说明。"""
    client = _client(404, {"code": 40003, "message": "知识库不存在"})
    with pytest.raises(KnowledgeUnavailable) as caught:
        await client.search({}, str(uuid.uuid4()), {"query": "甲"})
    assert "404" in caught.value.message
    assert "知识库不存在" in caught.value.message
    assert caught.value.upstream_status == 404


async def test_a_server_error_still_reads_as_unavailable() -> None:
    """验证上游服务端异常时报告知识库暂时不可用。"""
    client = _client(503, {})
    with pytest.raises(KnowledgeUnavailable) as caught:
        await client.search({}, str(uuid.uuid4()), {"query": "甲"})
    assert caught.value.message == "知识库暂时不可用"
    assert caught.value.upstream_status == 503


async def test_removed_chunk_requires_retrieval_instead_of_retry() -> None:
    """验证读取已删除知识块时提示重新检索并保留 404 状态。"""
    client = KnowledgeClient(base_url="http://knowledge.test", timeout_s=1)
    client.use_transport(
        httpx.MockTransport(
            lambda _request: httpx.Response(
                404,
                json={"code": 42318, "message": "知识块不存在", "data": None},
            )
        )
    )
    with pytest.raises(AppError, match="重新检索") as caught:
        await client.read_chunk({}, "base", "chunk")
    assert caught.value.http_status == 404
    await client.close()


async def test_chunk_read_keeps_the_requested_window_and_identity() -> None:
    """验证读取知识块时保留分片窗口参数、身份头与链路标识。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言请求参数与请求头后返回模拟知识块内容。Args: request。"""
        assert request.method == "GET"
        assert request.url.path.endswith("/knowledge-bases/base/chunks/chunk")
        assert dict(request.url.params) == {"offset": "1200", "limit": "400"}
        assert request.headers["X-Auth-User-Id"] == "caller"
        assert request.headers["traceparent"]
        return httpx.Response(
            200,
            json={
                "data": {"text": "原文", "next_offset": None, "has_more": False}
            },
        )

    client = KnowledgeClient(base_url="http://knowledge.test", timeout_s=1)
    client.use_transport(httpx.MockTransport(handler))
    result = await client.read_chunk(
        {"X-Auth-User-Id": "caller"}, "base", "chunk", (1200, 400)
    )
    assert result == {"text": "原文", "next_offset": None, "has_more": False}
    await client.close()


@pytest.mark.parametrize(
    "body", [{"code": {}}, {"detail": "Not Found"}, {"code": 50000}, []]
)
async def test_unknown_404_is_not_mistaken_for_a_deleted_object(
    body: object,
) -> None:
    """验证未知格式的 404 响应按不可用处理而非已删除对象。Args: body。"""
    client = KnowledgeClient(base_url="http://knowledge.test", timeout_s=1)
    client.use_transport(
        httpx.MockTransport(lambda _request: httpx.Response(404, json=body))
    )
    with pytest.raises(KnowledgeUnavailable):
        await client.read_chunk({}, "base", "chunk")
    await client.close()
