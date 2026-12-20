"""验证对话会话自动命名的持久化、幂等跳过与兜底契约。"""

import uuid
from collections.abc import Callable, Sequence
from typing import Any

import pytest
from langchain_core.messages import AIMessage, BaseMessage

from knowledge_server.apps.chat.models import ChatSession
from knowledge_server.apps.chat.services.title_service import autotitle
from llmcore import ModelChoice
from llmcore.errors import ModelUnavailable

pytestmark = pytest.mark.requires_postgres

# 测试会话所属用户标识
OWNER = uuid.UUID("01a06000-0000-7000-8000-00000000f001")
# 自动命名用例共用的问答示例
EXCHANGE = ("冷凝器出口温度的上限是多少？另外压差怎么算", "不得高于 65 ℃。")


class _Model:
    """提供返回固定标题的测试模型替身。"""

    def __init__(self, reply: str) -> None:
        """初始化固定回复内容与调用计数。Args: reply。"""
        self.reply = reply
        self.calls = 0

    async def respond(
        self,
        *,
        choice: ModelChoice,
        messages: list[BaseMessage],
        tools: Sequence[Any] = (),
        **rest: Any,
    ) -> BaseMessage:
        """累加调用次数并返回固定标题消息。

        Args: choice, messages, tools, rest。
        """
        del choice, messages, tools, rest
        self.calls += 1
        return AIMessage(content=self.reply)


class _DeadModel:
    """提供始终抛不可用异常的测试模型替身。"""

    async def respond(self, **rest: Any) -> BaseMessage:
        """直接抛出模型不可用异常。Args: rest。"""
        del rest
        raise ModelUnavailable("这一路此刻不行")


async def _seeded(sessions: Callable[[], Any], title: str = "") -> uuid.UUID:
    """创建测试会话并返回其标识。Args: sessions, title。"""
    async with sessions() as session:
        row = ChatSession(user_id=OWNER, title=title)
        session.add(row)
        await session.flush()
        return row.id


async def _title_of(sessions: Callable[[], Any], one: uuid.UUID) -> str:
    """查询指定会话的当前标题。Args: sessions, one。"""
    async with sessions() as session:
        row = await session.get(ChatSession, one)
        assert row is not None
        return row.title


async def test_an_untitled_session_gets_named_and_bumps_the_row_version(
    db_sessions: Callable[[], Any],
) -> None:
    """验证未命名会话会被自动命名并递增行版本号。Args: db_sessions。"""
    one = await _seeded(db_sessions)
    made = await autotitle(
        db_sessions,
        _Model("「冷却水运行参数」。"),  # pyright: ignore[reportArgumentType]
        one,
        EXCHANGE,
    )
    assert made is not None
    assert made.title == "冷却水运行参数"
    assert made.row_version == 2
    assert await _title_of(db_sessions, one) == "冷却水运行参数"


async def test_a_session_the_user_already_named_is_left_alone(
    db_sessions: Callable[[], Any],
) -> None:
    """验证已命名会话不会被覆盖且不调用模型。Args: db_sessions。"""
    model = _Model("模型起的名字")
    one = await _seeded(db_sessions, title="我自己起的")
    assert (
        await autotitle(
            db_sessions,
            model,  # pyright: ignore[reportArgumentType]
            one,
            EXCHANGE,
        )
        is None
    )
    assert await _title_of(db_sessions, one) == "我自己起的"
    assert model.calls == 0


async def test_a_dead_model_falls_back_to_the_head_of_the_question(
    db_sessions: Callable[[], Any],
) -> None:
    """验证模型不可用时回退为问题开头作为标题。Args: db_sessions。"""
    one = await _seeded(db_sessions)
    made = await autotitle(
        db_sessions,
        _DeadModel(),  # pyright: ignore[reportArgumentType]
        one,
        EXCHANGE,
    )
    assert made is not None
    assert made.title == "冷凝器出口温度的上限是多少？另外"


async def test_a_reply_of_only_punctuation_also_falls_back(
    db_sessions: Callable[[], Any],
) -> None:
    """验证仅返回标点的模型回复会回退为问题开头。Args: db_sessions。"""
    one = await _seeded(db_sessions)
    made = await autotitle(
        db_sessions,
        _Model("。。。"),  # pyright: ignore[reportArgumentType]
        one,
        EXCHANGE,
    )
    assert made is not None
    assert made.title.startswith("冷凝器出口温度")


async def test_an_empty_question_names_nothing(
    db_sessions: Callable[[], Any],
) -> None:
    """验证空问题不会触发自动命名。Args: db_sessions。"""
    one = await _seeded(db_sessions)
    assert (
        await autotitle(
            db_sessions,
            _Model("随便"),  # pyright: ignore[reportArgumentType]
            one,
            ("   ", "答案"),
        )
        is None
    )
