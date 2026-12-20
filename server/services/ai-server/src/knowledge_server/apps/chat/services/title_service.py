"""为尚未命名的聊天会话自动生成首轮标题。"""

import asyncio
import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass

from langchain_core.messages import HumanMessage, SystemMessage
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.models import ChatSession
from lib.logging import get_logger
from llmcore import ModelChoice
from llmcore.deltas import text_of
from llmcore.errors import ModelDisabled, ModelRejected, ModelUnavailable
from llmcore.turn import Responder

_logger = get_logger("knowledge.chat.title")

Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]

MAX_TITLE_CHARS = 16  # 会话标题最大字符数
MAX_QUESTION_CHARS = 200  # 命名参考提问最大字符数
MAX_ANSWER_CHARS = 400  # 命名参考回答最大字符数
TITLE_TIMEOUT_S = 5.0  # 标题生成超时秒数

# 标题首尾需剥离的标点字符
_TRIM = "“”「」《》【】\"' 。.！!？?：:、,，"

_PROMPT = (  # 标题生成系统提示词
    "给下面这轮对话起一个标题，用来在会话清单里认出它。"
    f"要求：不超过 {MAX_TITLE_CHARS} 个字、只回标题本身、"
    "不要引号、不要句号、不要「关于」这类废话开头。"
)


@dataclass(frozen=True)
class SessionTitled:
    """表示聊天会话已完成自动命名的结果。"""

    title: str
    row_version: int


def fallback_title(question: str) -> str:
    """根据首轮提问生成兜底会话标题。

    Args: question。
    """
    return " ".join(question.split())[:MAX_TITLE_CHARS].strip()


def _cleaned(raw: str) -> str:
    """规整模型生成的候选会话标题文本。

    Args: raw。
    """
    return " ".join(raw.split()).strip(_TRIM)[:MAX_TITLE_CHARS].strip(_TRIM)


async def _asked(model: Responder, question: str, answer: str) -> str:
    """调用模型生成候选标题，失败时返回空字符串。

    Args: model, question, answer。
    """
    body = (
        f"问：{question[:MAX_QUESTION_CHARS]}\n"
        f"答：{answer[:MAX_ANSWER_CHARS]}"
    )
    try:
        async with asyncio.timeout(TITLE_TIMEOUT_S):
            reply = await model.respond(
                choice=ModelChoice(kind="summary", effort="none"),
                messages=[
                    SystemMessage(content=_PROMPT),
                    HumanMessage(content=body),
                ],
                tools=(),
            )
    except (
        TimeoutError,
        ModelDisabled,
        ModelUnavailable,
        ModelRejected,
    ) as error:
        _logger.warning(
            "kb_chat_title_failed",
            "起标题没成，退回用户那句话的开头",
            reason=type(error).__name__,
        )
        return ""
    return _cleaned(text_of(reply))


async def _needs_title(sessions: Sessions, chat_session_id: uuid.UUID) -> bool:
    """检查指定聊天会话当前是否需要自动命名。

    Args: sessions, chat_session_id。
    """
    async with sessions() as session:
        row = await session.get(ChatSession, chat_session_id)
        return row is not None and not row.title


async def _stored(
    sessions: Sessions, chat_session_id: uuid.UUID, title: str
) -> SessionTitled | None:
    """在会话仍无标题时保存新标题并推进版本。

    Args: sessions, chat_session_id, title。
    """
    async with sessions() as session:
        row = await session.get(
            ChatSession, chat_session_id, with_for_update=True
        )
        if row is None or row.title:
            return None
        row.title = title
        row.row_version += 1
        await session.flush()
        made = SessionTitled(title=row.title, row_version=row.row_version)
    _logger.info(
        "kb_chat_session_titled",
        "对话已自动命名",
        session_id=str(chat_session_id),
    )
    return made


async def autotitle(
    sessions: Sessions,
    model: Responder,
    chat_session_id: uuid.UUID,
    exchange: tuple[str, str],
) -> SessionTitled | None:
    """为尚未命名的聊天会话生成并保存标题。

    Args: sessions, model, chat_session_id, exchange（首轮问答文本对）。
    """
    question, answer = exchange
    if not question.strip() or not await _needs_title(
        sessions, chat_session_id
    ):
        return None
    title = await _asked(model, question, answer) or fallback_title(question)
    if not title:
        return None
    return await _stored(sessions, chat_session_id, title)
