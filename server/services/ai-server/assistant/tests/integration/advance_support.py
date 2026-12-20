"""提供助手回合 HTTP 集成测试的装配与调用辅助。"""

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.deps import get_advance_deps
from ai_assistant.apps.chat.services.advance_service import AdvanceDeps
from ai_assistant.apps.chat.services.memory import NullSummarizer
from ai_assistant.apps.chat.services.tools.providers.server import ServerTools
from ai_assistant.llm import GuardedModel
from ai_assistant.llm.ports import ModelChoice, ModelKind
from integration.conftest import DbStack
from lib.resilience import CircuitBreaker
from llmcore.testing import tool_call

SESSIONS_URL = "/api/v1/assistant/sessions"  # 助手会话接口根路径


def asks(tool: str, call_id: str, /, **arguments: Any) -> AIMessage:
    """构造包含单次工具调用的模型响应消息。Args: tool, call_id, arguments。"""
    return AIMessage(
        content="", tool_calls=[tool_call(tool, call_id, **arguments)]
    )


def install(
    stack: DbStack, model: BaseChatModel, asked: list[ModelKind] | None = None
) -> None:
    """向测试应用注入脚本模型与回合推进依赖。Args: stack, model, asked。"""

    async def source(choice: ModelChoice) -> BaseChatModel:
        """记录模型档位并返回预置测试模型。Args: choice。"""
        if asked is not None:
            asked.append(choice.kind)
        return model

    @asynccontextmanager
    async def sessions() -> AsyncIterator[AsyncSession]:
        """提供测试用的异步数据库会话上下文。"""
        async with stack.sessions() as session:
            yield session
            await session.commit()

    stack.app.dependency_overrides[get_advance_deps] = lambda: AdvanceDeps(
        sessions=sessions,
        model=GuardedModel(source=source, breaker=CircuitBreaker(name="model")),
        server_tools=ServerTools(),
        summarizer=lambda _profile: NullSummarizer(),
    )


async def new_session(client: httpx.AsyncClient) -> str:
    """创建用于集成测试的新助手会话。Args: client。"""
    response = await client.post(
        SESSIONS_URL,
        json={"surface_kind": "dashboard-editor", "title": "绑点"},
    )
    assert response.status_code == 201
    return str(response.json()["data"]["id"])


def events(body: str) -> list[tuple[str, dict[str, Any]]]:
    """解析事件流文本为事件名与载荷列表。Args: body。"""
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


async def advance(
    client: httpx.AsyncClient, session_id: str, **body: Any
) -> list[tuple[str, dict[str, Any]]]:
    """调用回合推进接口并返回解析后的事件序列。

    Args: client, session_id, body。
    """
    response = await client.post(
        f"{SESSIONS_URL}/{session_id}:advance",
        json={"surface_kind": "dashboard-editor", **body},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    return events(response.text)
