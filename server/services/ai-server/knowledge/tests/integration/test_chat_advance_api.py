"""验证对话推进接口的事件流、工具调用、持久化与引用回放契约。"""

import json
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from integration.conftest import DbStack
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.deps import get_advance_deps
from knowledge_server.apps.chat.services.advance_service import AdvanceDeps
from knowledge_server.apps.chat.services.citations import Ledger
from knowledge_server.apps.chat.services.scope import BaseScope
from knowledge_server.apps.chat.services.tools import ToolDeps, build_registry
from knowledge_server.apps.chat.services.tools.client import ASK_TOOL
from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud.figure import FigureWrite
from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.schemas import HitOut, LocatorOut
from knowledge_server.settings import API_PREFIX
from lib.resilience import CircuitBreaker
from llmcore import ModelChoice
from llmcore.guard import GuardedModel
from llmcore.memory import NullSummarizer
from llmcore.testing import ScriptedChat, StreamingChat, asks
from llmcore.tools.registry import ToolRegistry, registry_of
from llmcore.tools.shapes import ToolSpec, object_schema

pytestmark = pytest.mark.requires_postgres

URL = f"{API_PREFIX}/chat-sessions"  # 对话会话接口路径


def _install(
    stack: DbStack,
    model: BaseChatModel,
    tools: Callable[[BaseScope, Ledger], ToolRegistry] | None = None,
    choices: list[ModelChoice] | None = None,
) -> None:
    """将测试模型与会话依赖装配到应用。

    Args: stack, model, tools, choices。
    """

    async def source(choice: ModelChoice) -> BaseChatModel:
        """记录模型选择并返回测试模型。Args: choice。"""
        if choices is not None:
            choices.append(choice)
        return model

    @asynccontextmanager
    async def sessions() -> AsyncIterator[AsyncSession]:
        """提供在正常退出时提交的异步会话。"""
        async with stack.sessions() as session:
            yield session
            await session.commit()

    def real_tools(scope: BaseScope, ledger: Ledger) -> ToolRegistry:
        """构建绑定指定范围与引用账本的工具注册表。Args: scope, ledger。"""
        return build_registry(
            ToolDeps(
                sessions=sessions,
                strategies=(),
                scope=scope,
                ledger=ledger,
            )
        )

    stack.app.dependency_overrides[get_advance_deps] = lambda: AdvanceDeps(
        sessions=sessions,
        model=GuardedModel(source=source, breaker=CircuitBreaker(name="m")),
        tools=tools or real_tools,
        summarizer=NullSummarizer(),
    )


async def _new_session(client: httpx.AsyncClient) -> str:
    """创建新对话会话并返回其标识。Args: client。"""
    response = await client.post(URL, json={"title": "问问"})
    assert response.status_code == 201
    return str(response.json()["data"]["id"])


def _events(body: str) -> list[tuple[str, dict[str, Any]]]:
    """解析 SSE 响应体中的事件名称与载荷列表。Args: body。"""
    found: list[tuple[str, dict[str, Any]]] = []
    for chunk in body.strip().split("\n\n"):
        lines = chunk.splitlines()
        name = next(
            x.removeprefix("event: ") for x in lines if x.startswith("event: ")
        )
        data = next(
            x.removeprefix("data: ") for x in lines if x.startswith("data: ")
        )
        found.append((name, json.loads(data)))
    return found


async def _advance(
    client: httpx.AsyncClient, session_id: str, **body: Any
) -> list[tuple[str, dict[str, Any]]]:
    """调用推进接口并返回解析后的事件列表。Args: client, session_id, body。"""
    response = await client.post(
        f"{URL}/{session_id}:advance", json={"client_tools": [ASK_TOOL], **body}
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    return _events(response.text)


async def test_a_plain_answer_streams_a_delta_a_step_then_done(
    db_stack: DbStack,
) -> None:
    """验证普通问答依次输出增量、步骤与完成事件。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="9.8 MPa [1]")))
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="上限多少")

    assert [name for name, _ in events] == [
        "message.delta",
        "step",
        "turn.done",
    ]
    assert events[-1][1]["reply"] == "9.8 MPa [1]"


async def test_selected_effort_reaches_the_chat_model(
    db_stack: DbStack,
) -> None:
    """验证推理强度参数会传递给对话模型选择逻辑。Args: db_stack。"""
    choices: list[ModelChoice] = []
    _install(
        db_stack, ScriptedChat(reply=AIMessage(content="好")), choices=choices
    )
    session_id = await _new_session(db_stack.client)
    await _advance(
        db_stack.client, session_id, user_text="在吗", reasoning_effort="low"
    )
    assert choices == [ModelChoice(effort="low")]


async def test_the_turn_is_persisted_with_its_steps(
    db_stack: DbStack,
) -> None:
    """验证完成回合后消息、步骤与列表可见性均已持久化。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="好")))
    session_id = await _new_session(db_stack.client)
    before = await db_stack.client.get(URL)
    assert session_id not in [
        one["id"] for one in before.json()["data"]["items"]
    ]
    await _advance(db_stack.client, session_id, user_text="在吗")

    detail = await db_stack.client.get(f"{URL}/{session_id}")
    messages = detail.json()["data"]["messages"]

    assert [m["role"] for m in messages] == ["user", "assistant"]
    assert len(messages[-1]["steps"]) == 1
    listed = await db_stack.client.get(URL)
    assert session_id in [one["id"] for one in listed.json()["data"]["items"]]


async def test_asking_the_user_stops_the_stream_and_is_recorded(
    db_stack: DbStack,
) -> None:
    """验证反问工具会暂停事件流并持久化待续步骤。Args: db_stack。"""
    _install(
        db_stack,
        ScriptedChat(
            script=[
                asks(
                    ASK_TOOL,
                    "q1",
                    question="哪台锅炉",
                    options=[
                        {"value": "k1", "label": "1 号"},
                        {"value": "k2", "label": "2 号"},
                    ],
                )
            ]
        ),
    )
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="上限多少")

    assert events[-1][0] == "client_tool.request"
    call = events[-1][1]["calls"][0]
    assert call["name"] == ASK_TOOL
    assert call["arguments"]["options"][0]["value"] == "k1"

    detail = await db_stack.client.get(f"{URL}/{session_id}")
    steps = detail.json()["data"]["messages"][-1]["steps"]
    assert [s["state"] for s in steps][-1] == "awaiting_client"


async def test_the_picked_option_resumes_the_turn(db_stack: DbStack) -> None:
    """验证提交用户选择后可续跑回合且模型可见所选内容。Args: db_stack。"""
    model = ScriptedChat(
        script=[
            asks(ASK_TOOL, "q1", question="哪台", options=[]),
            AIMessage(content="1 号锅炉上限 9.8 MPa"),
        ]
    )
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="上限多少")

    events = await _advance(
        db_stack.client,
        session_id,
        tool_results=[{"call_id": "q1", "output": {"picked": ["k1"]}}],
    )

    assert events[-1][0] == "turn.done"
    assert "1 号" in events[-1][1]["reply"]
    fed = "".join(str(one.content) for one in model.seen[-1])
    assert "k1" in fed


async def test_the_ask_tool_is_not_offered_when_the_page_did_not_report_it(
    db_stack: DbStack,
) -> None:
    """验证前端未声明反问能力时不会向模型暴露该工具。Args: db_stack。"""
    model = ScriptedChat(reply=AIMessage(content="好"))
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)

    response = await db_stack.client.post(
        f"{URL}/{session_id}:advance",
        json={"user_text": "在吗", "client_tools": []},
    )

    assert response.status_code == 200
    offered = {
        str(one["function"]["name"])
        for one in model.bound
        if isinstance(one, dict) and "function" in one
    }
    assert ASK_TOOL not in offered
    assert "kb.search" in offered


async def test_text_and_tool_results_together_are_refused_up_front(
    db_stack: DbStack,
) -> None:
    """验证同时传入文本与工具回执会被拒绝。Args: db_stack。"""
    _install(db_stack, ScriptedChat())
    session_id = await _new_session(db_stack.client)

    response = await db_stack.client.post(
        f"{URL}/{session_id}:advance",
        json={"user_text": "x", "tool_results": [{"call_id": "a"}]},
    )

    assert response.status_code == 400


@pytest.mark.parametrize("text", ["", "   \n "])
async def test_a_blank_question_is_refused_before_any_turn_runs(
    db_stack: DbStack, text: str
) -> None:
    """验证空白提问在调用模型前即被拒绝。Args: db_stack, text。"""
    model = ScriptedChat(reply=AIMessage(content="好"))
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)

    response = await db_stack.client.post(
        f"{URL}/{session_id}:advance", json={"user_text": text}
    )

    assert response.status_code == 400
    assert model.calls == 0


async def test_the_thinking_is_streamed_but_never_stored(
    db_stack: DbStack,
) -> None:
    """验证推理内容仅通过事件流推送而不落库保存。Args: db_stack。"""
    _install(db_stack, StreamingChat(parts=[("查到了", "先列库再检索")]))
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="上限")

    thoughts = [
        body["text"]
        for name, body in events
        if name == "message.delta" and body["channel"] == "reasoning"
    ]
    assert thoughts == ["先列库再检索"]
    detail = await db_stack.client.get(f"{URL}/{session_id}")
    stored = json.dumps(detail.json()["data"]["messages"], ensure_ascii=False)
    assert "先列库" not in stored


async def test_someone_elses_session_cannot_be_advanced(
    db_stack: DbStack,
) -> None:
    """验证推进他人或不存在的会话会返回 404。Args: db_stack。"""
    _install(db_stack, ScriptedChat())
    response = await db_stack.client.post(
        f"{URL}/{uuid.uuid4()}:advance", json={"user_text": "x"}
    )

    assert response.status_code == 404


async def test_no_chat_endpoint_means_an_honest_409(db_stack: DbStack) -> None:
    """验证未装配对话模型依赖时返回 409 及对应业务错误码。Args: db_stack。"""
    db_stack.app.dependency_overrides.pop(get_advance_deps, None)
    session_id = await _new_session(db_stack.client)

    response = await db_stack.client.post(
        f"{URL}/{session_id}:advance", json={"user_text": "在吗"}
    )

    assert response.status_code == 409
    assert response.json()["code"] == 42321


@dataclass(frozen=True)
class _MarkingSearch:
    """提供仅执行角标登记的检索工具替身。"""

    hit: HitOut
    ledger: Ledger
    name = "marking"

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回替身工具的声明规格。"""
        return (
            ToolSpec(
                name="kb.search",
                description="检索",
                parameters=object_schema({}, []),
                runs_on="server",
            ),
        )

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """为预置命中记录登记并返回引用角标。Args: name, arguments。"""
        del name, arguments
        return {"mark": self.ledger.mark(self.hit, "现场资料", self.hit.text)}


_FIGURE_HASH = "e" * 64  # 测试插图内容哈希


async def _seeded_chunk(session: AsyncSession) -> KnowledgeChunk:
    """创建测试库、文档及文本块并返回该文本块。Args: session。"""
    base = await crud.knowledge_base.insert_base(
        session,
        crud.knowledge_base.BaseWrite(
            name=f"引用测试 {uuid.uuid4().hex[:6]}",
            description="",
            owner_id="tester",
            embedding_model=None,
            dimensions=None,
            retrieval_strategy="hybrid",
        ),
    )
    source = await crud.source.insert_source(
        session, base.id, "upload", "上传", {}
    )
    document = KnowledgeDocument(
        base_id=base.id,
        source_id=source.id,
        external_ref="knowledge/x/规程.pdf",
        title="冷却水系统操作规程",
        content_hash="d" * 64,
    )
    session.add(document)
    await session.flush()
    chunk = KnowledgeChunk(
        base_id=base.id,
        document_id=document.id,
        ordinal=0,
        text="冷凝器出口温度不得高于 65 ℃",
    )
    session.add(chunk)
    await session.flush()
    return chunk


async def _seeded_with_a_figure(
    stack: DbStack,
) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    """创建关联插图的测试文档与文本块并返回标识。Args: stack。"""
    async with stack.sessions() as session:
        chunk = await _seeded_chunk(session)
        made = await crud.figure.replace_figures(
            session,
            chunk.base_id,
            chunk.document_id,
            [
                FigureWrite(
                    ordinal=0,
                    kind="image",
                    page=2,
                    caption="图 1 冷却水回路",
                    object_key="knowledge/x/y/figures/e.jpg",
                    media_type="image/jpeg",
                    byte_size=64,
                    content_hash=_FIGURE_HASH,
                    bbox={},
                )
            ],
        )
        figure_id = made[_FIGURE_HASH]
        await crud.figure.link_figures(session, [(chunk.id, figure_id, 0)])
        await session.commit()
        return chunk.document_id, chunk.id, figure_id


async def test_the_citations_survive_a_reload_with_their_figures(
    db_stack: DbStack,
) -> None:
    """验证引用及关联插图在重新查询会话详情后保持一致。Args: db_stack。"""
    document_id, chunk_id, figure_id = await _seeded_with_a_figure(db_stack)
    hit = HitOut(
        chunk_id=chunk_id,
        document_id=document_id,
        document_title="冷却水系统操作规程",
        text="冷凝器出口温度不得高于 65 ℃",
        heading_path="二、运行参数",
        locator=LocatorOut(page=2, label="第 2 页 · 二、运行参数"),
        score=0.9,
        why="关键词命中",
    )
    _install(
        db_stack,
        ScriptedChat(
            script=[
                AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "t1", "name": "kb.search", "args": {}},
                    ],
                ),
                AIMessage(content="上限是 65 ℃①"),
            ]
        ),
        tools=lambda _scope, ledger: registry_of(
            (_MarkingSearch(hit, ledger),)
        ),
    )
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="上限多少")

    live = [body for name, body in events if name == "citations"]
    assert len(live) == 1

    detail = await db_stack.client.get(f"{URL}/{session_id}")
    cited = detail.json()["data"]["messages"][-1]["citations"]
    assert [one["marker"] for one in cited] == ["①"]
    assert cited[0]["document_id"] == str(document_id)
    assert [fig["id"] for fig in cited[0]["figures"]] == [str(figure_id)]
    assert cited == live[0]["items"]


async def test_a_turn_without_markers_stores_no_citations(
    db_stack: DbStack,
) -> None:
    """验证无角标回合读取引用时返回空列表。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="资料里没写")))
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="上限多少")

    detail = await db_stack.client.get(f"{URL}/{session_id}")
    assert detail.json()["data"]["messages"][-1]["citations"] == []


async def test_skill_roundtrip_persists_conversation_and_receipts(
    db_stack: DbStack,
) -> None:
    """验证技能加载工具往返及回执持久化契约。Args: db_stack。"""
    model = ScriptedChat(
        script=[
            asks("skills.load", "load", name="knowledge-retrieval"),
            AIMessage(content="已加载资料检索流程"),
        ]
    )
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)
    events = await _advance(
        db_stack.client,
        session_id,
        user_text="查设备手册",
    )
    assert events[-1][0] == "turn.done"
    detail = (await db_stack.client.get(f"{URL}/{session_id}")).json()["data"]
    steps = [
        step for message in detail["messages"] for step in message["steps"]
    ]
    load = next(step for step in steps if step["name"] == "skills.load")
    assert load["state"] == "succeeded"
    body = json.loads(load["output_json"]["body"])
    assert body["name"] == "knowledge-retrieval"
    assert body["ok"] is True
    assert body["instructions"]


async def test_search_in_the_only_selected_empty_base_ends_without_looping(
    db_stack: DbStack,
) -> None:
    """验证仅选中空库时检索会直接结束并提示无文档。Args: db_stack。"""
    client = db_stack.client
    created = await client.post(
        f"{API_PREFIX}/knowledge-bases", json={"name": "空库"}
    )
    base_id = created.json()["data"]["id"]
    session = await client.post(
        URL, json={"title": "查资料", "base_scope_ids": [base_id]}
    )
    session_id = session.json()["data"]["id"]
    _install(
        db_stack,
        ScriptedChat(
            reply=asks("kb.search", "repeat", base_id=base_id, query="编号")
        ),
    )
    events = await _advance(client, session_id, user_text="交接编号是多少")
    name, result = events[-1]
    assert name == "turn.done"
    assert "没有文档" in result["reply"]
    detail = await client.get(f"{URL}/{session_id}")
    assert result["reply"] in detail.text
    assert "citations" not in [name for name, _ in events]
