"""持久会话摘要的切分、复用与更新。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import TYPE_CHECKING

from sqlalchemy import update

from ai_assistant.apps.chat.models import ChatSession
from ai_assistant.apps.chat.services.context_budget import (
    MIN_RECENT_MESSAGES,
    bounded_fold,
    tokens_of,
)
from ai_assistant.settings import MAX_HISTORY_MESSAGES
from llmcore.memory import HistoryRow, Summary, history, summarize
from llmcore.ports import ModelChoice

if TYPE_CHECKING:
    from ai_assistant.apps.chat.services.advance_service import (
        AdvanceDeps,
        LoadedContext,
    )


async def summary_of(
    deps: AdvanceDeps, chat_session_id: uuid.UUID, loaded: LoadedContext
) -> Summary | None:
    """获取或生成本轮适用的会话摘要。

    Args: deps, chat_session_id, loaded。
    """
    window = (
        (deps.vision_context_tokens or deps.context_tokens)
        if loaded.choice.kind == "vision"
        else deps.context_tokens
    )
    dropped, kept = summary_partition(loaded.rows, window)
    if not dropped:
        return None
    through = kept[0].seq if kept else dropped[-1].seq + 1
    stored = loaded.summary
    stamp = summarize.stamp_of(
        ModelChoice(kind="summary", profile=loaded.choice.profile)
    )
    if (
        stored is not None
        and stored.model == stamp
        and stored.through_seq >= through
    ):
        return stored
    previous_stored = (
        stored if stored is not None and stored.model == stamp else None
    )
    fold_rows, previous = bounded_fold(dropped, previous_stored, window)
    folded = await deps.summarizer(loaded.choice.profile).fold(
        fold_rows, through, previous
    )
    if folded is None:
        return stored
    await _save_summary(deps, chat_session_id, folded)
    return folded


def summary_partition(
    rows: Sequence[HistoryRow], context_tokens: int
) -> tuple[list[HistoryRow], list[HistoryRow]]:
    """按消息条数与容量预算划分可摘要部分与保留部分。

    Args: rows, context_tokens。
    """
    limit = MAX_HISTORY_MESSAGES
    dropped, kept = history.split(rows, limit)
    while (
        len(kept) > MIN_RECENT_MESSAGES
        and tokens_of(history.replay(kept)) > context_tokens * 0.55
    ):
        limit = max(MIN_RECENT_MESSAGES, len(kept) - 1)
        next_dropped, next_kept = history.split(rows, limit, step=1)
        if len(next_kept) < MIN_RECENT_MESSAGES:
            break
        dropped, kept = next_dropped, next_kept
    return dropped, kept


async def _save_summary(
    deps: AdvanceDeps, chat_session_id: uuid.UUID, summary: Summary
) -> None:
    """持久化新生成的会话摘要。

    Args: deps, chat_session_id, summary。
    """
    async with deps.sessions() as session:
        await session.execute(
            update(ChatSession)
            .where(ChatSession.id == chat_session_id)
            .values(summary_json=summarize.as_json(summary))
        )
