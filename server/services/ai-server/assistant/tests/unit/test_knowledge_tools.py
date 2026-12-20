"""验证知识库工具的只读契约、参数校验、身份头转发与响应摘要处理。"""

from typing import Any

import pytest

from ai_assistant.apps.chat.services.tools.providers.knowledge import (
    KNOWLEDGE_SPECS,
    MAX_SNIPPET_CHARS,
    KnowledgeTools,
)
from llmcore.tools.ports import UnknownTool


class _Client:
    """记录调用参数并返回预设响应的模拟知识库客户端。"""

    def __init__(self, answer: object) -> None:
        """初始化模拟客户端并保存预设响应。Args: answer。"""
        self._answer = answer
        self.seen: list[tuple[str, dict[str, str], object]] = []

    async def list_bases(
        self, headers: dict[str, str], *, page: int = 1, size: int = 20
    ) -> object:
        """记录查询知识库列表请求并返回预设响应。Args: headers, page, size。"""
        self.seen.append(("list", headers, (page, size)))
        return self._answer

    async def search(
        self, headers: dict[str, str], base_id: str, body: dict[str, Any]
    ) -> object:
        """记录检索请求并返回预设响应。Args: headers, base_id, body。"""
        self.seen.append(("search", headers, (base_id, body)))
        return self._answer


def _tools(
    answer: object, headers: dict[str, str] | None = None
) -> KnowledgeTools:
    """构造注入模拟客户端的知识库工具实例。Args: answer, headers。"""
    return KnowledgeTools(
        client=_Client(answer),  # pyright: ignore[reportArgumentType]
        headers=headers or {},
    )


async def test_no_knowledge_deployment_raises_by_name() -> None:
    """验证未接入知识库时调用工具会明确报错。"""
    with pytest.raises(UnknownTool, match="没有接知识库"):
        await KnowledgeTools().run("knowledge.list_bases", {})


async def test_an_unknown_tool_name_raises() -> None:
    """验证调用未知工具名时抛出未知工具异常。"""
    with pytest.raises(UnknownTool):
        await _tools({}).run("knowledge.delete_everything", {})


async def test_listing_bases_keeps_only_what_the_model_needs() -> None:
    """验证知识库列表返回结果仅保留模型所需字段。"""
    made = await _tools({"items": [{"id": "1", "name": "手册库"}]}).run(
        "knowledge.list_bases", {}
    )
    assert made["bases"] == [
        {
            "id": "1",
            "name": "手册库",
            "description": "",
            "document_count": 0,
        }
    ]


async def test_the_identity_headers_go_upstream() -> None:
    """验证工具调用将身份头原样转发至上游客户端。"""
    tools = _tools({"items": []}, {"X-Auth-Sig": "abc"})
    await tools.run("knowledge.list_bases", {})
    client = tools.client
    assert client is not None
    assert client.seen[0][1] == {
        "X-Auth-Sig": "abc"
    }  # pyright: ignore[reportAttributeAccessIssue]


async def test_search_passes_the_query_through() -> None:
    """验证检索工具将查询参数与默认策略透传至上游客户端。"""
    tools = _tools({"hits": [], "strategy": "hybrid", "note": ""})
    await tools.run(
        "knowledge.search",
        {
            "base_id": "0190a000-0000-7000-8000-000000000b01",
            "query": "出口温度",
            "limit": 3,
        },
    )
    client = tools.client
    assert client is not None
    _kind, _headers, sent = client.seen[
        0
    ]  # pyright: ignore[reportAttributeAccessIssue]
    assert sent == (
        "0190a000-0000-7000-8000-000000000b01",
        {"query": "出口温度", "limit": 3, "strategy": "hybrid"},
    )


async def test_a_missing_argument_raises_instead_of_guessing() -> None:
    """验证检索缺少必填参数时明确报错。"""
    with pytest.raises(UnknownTool, match="base_id"):
        await _tools({}).run("knowledge.search", {"query": "甲"})


async def test_the_note_reaches_the_model() -> None:
    """验证上游返回的提示说明会被原样透传。"""
    made = await _tools(
        {"hits": [], "strategy": "hybrid", "note": "只走了关键词那一路"}
    ).run(
        "knowledge.search",
        {"base_id": "0190a000-0000-7000-8000-000000000b01", "query": "甲"},
    )
    assert made["note"] == "只走了关键词那一路"


async def test_a_long_snippet_is_trimmed() -> None:
    """验证过长的检索片段会被截断至长度上限并保留定位信息。"""
    made = await _tools(
        {
            "hits": [
                {
                    "chunk_id": "c",
                    "document_title": "手册",
                    "text": "字" * (MAX_SNIPPET_CHARS + 500),
                    "locator": {"label": "第 12 页"},
                }
            ]
        }
    ).run(
        "knowledge.search",
        {"base_id": "0190a000-0000-7000-8000-000000000b01", "query": "甲"},
    )
    assert len(made["hits"][0]["text"]) == MAX_SNIPPET_CHARS
    assert made["hits"][0]["locator"] == "第 12 页"


async def test_an_unreadable_answer_never_looks_like_no_results() -> None:
    """验证上游返回无法解析的结果时给出说明而非伪装为空结果。"""
    made = await _tools("这不是一个对象").run(
        "knowledge.search",
        {"base_id": "0190a000-0000-7000-8000-000000000b01", "query": "甲"},
    )
    assert made["hits"] == []
    assert made["note"]


def test_every_spec_is_read_only_and_runs_on_the_server() -> None:
    """验证所有知识库工具规格均为服务端只读工具。"""
    assert {spec.runs_on for spec in KNOWLEDGE_SPECS} == {"server"}
    assert {spec.name for spec in KNOWLEDGE_SPECS} == {
        "knowledge.list_bases",
        "knowledge.search",
        "knowledge.read_chunk",
    }


async def test_search_keeps_incomplete_status_and_a_chunk_continuation() -> (
    None
):
    """验证检索结果保留未完成状态、轮次与知识块续读信息。"""
    made = await _tools(
        {
            "hits": [
                {"chunk_id": "c", "document_id": "d", "text": "字" * 1300}
            ],
            "strategy": "agentic",
            "rounds": 3,
            "is_complete": False,
            "note": "尚未查全",
        }
    ).run(
        "knowledge.search",
        {"base_id": "0190a000-0000-7000-8000-000000000b01", "query": "检查"},
    )
    assert made["is_complete"] is False
    assert made["rounds"] == 3
    assert made["hits"][0]["document_id"] == "d"
    assert made["hits"][0]["is_truncated"] is True
    assert made["hits"][0]["next_offset"] == 1200
