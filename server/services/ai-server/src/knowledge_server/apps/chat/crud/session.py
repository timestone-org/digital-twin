"""提供对话会话、消息与步骤的查询与写入能力，不负责提交事务。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import Select, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import ColumnElement

from knowledge_server.apps.chat.models import (
    ChatMessage,
    ChatSession,
    ChatStep,
)
from knowledge_server.apps.chat.models.message import FAILED_QUESTION_KEY
from lib.db import CrudBase, dialect_name_of, json_contains, utc_now

# 默认列表排序（末位保证顺序稳定）
DEFAULT_ORDER = (ChatSession.updated_at.desc(), ChatSession.id.asc())


def _for_context(dialect_name: str) -> ColumnElement[bool]:
    """构造排除失败回放提问的上下文筛选条件。Args: dialect_name。"""
    return ~json_contains(
        ChatMessage.content_json,
        {FAILED_QUESTION_KEY: True},
        dialect_name=dialect_name,
    )


class SessionCrud(CrudBase[ChatSession]):
    """管理对话会话及其消息、步骤的数据访问。"""

    def __init__(self) -> None:
        """初始化对话会话数据访问对象。"""
        super().__init__(ChatSession)

    @staticmethod
    def build_query(
        *, owner_id: uuid.UUID, is_archived: bool | None
    ) -> Select[tuple[ChatSession]]:
        """按归属用户与归档状态构造会话列表查询。

        Args: owner_id, is_archived（为空时不过滤）。
        """
        has_messages = (
            select(ChatMessage.id)
            .where(ChatMessage.session_id == ChatSession.id)
            .exists()
        )
        statement = select(ChatSession).where(
            ChatSession.user_id == owner_id, has_messages
        )
        if is_archived is not None:
            statement = statement.where(ChatSession.is_archived == is_archived)
        return statement.order_by(*DEFAULT_ORDER)

    async def lock_session(
        self, session: AsyncSession, chat_session_id: uuid.UUID
    ) -> None:
        """锁定指定对话会话以串行化写入。

        Args: session, chat_session_id。
        """
        await session.execute(
            select(ChatSession.id)
            .where(ChatSession.id == chat_session_id)
            .with_for_update()
        )

    async def touch_session(
        self, session: AsyncSession, chat_session_id: uuid.UUID
    ) -> None:
        """更新会话活跃时间并清除最近一次失败原因。

        Args: session, chat_session_id。
        """
        await session.execute(
            update(ChatSession)
            .where(ChatSession.id == chat_session_id)
            .values(updated_at=utc_now(), last_error=None)
        )

    async def record_error(
        self, session: AsyncSession, chat_session_id: uuid.UUID, reason: str
    ) -> None:
        """记录会话最近一次回合失败原因。

        Args: session, chat_session_id, reason。
        """
        await session.execute(
            update(ChatSession)
            .where(ChatSession.id == chat_session_id)
            .values(last_error=reason)
        )

    async def max_seq(
        self, session: AsyncSession, chat_session_id: uuid.UUID
    ) -> int:
        """查询会话当前最大消息序号，无消息时为零。

        Args: session, chat_session_id。
        """
        found = await session.execute(
            select(func.coalesce(func.max(ChatMessage.seq), 0)).where(
                ChatMessage.session_id == chat_session_id
            )
        )
        return int(found.scalar_one())

    async def last_message(
        self, session: AsyncSession, chat_session_id: uuid.UUID
    ) -> ChatMessage | None:
        """查询会话末尾消息。

        Args: session, chat_session_id。
        """
        return await session.scalar(
            select(ChatMessage)
            .where(ChatMessage.session_id == chat_session_id)
            .order_by(ChatMessage.seq.desc())
            .limit(1)
        )

    async def last_context_message_id(
        self, session: AsyncSession, chat_session_id: uuid.UUID
    ) -> uuid.UUID | None:
        """查询用于续跑回合的最后一条消息标识。

        Args: session, chat_session_id。
        """
        found = await session.execute(
            select(ChatMessage.id)
            .where(
                ChatMessage.session_id == chat_session_id,
                _for_context(dialect_name_of(session)),
            )
            .order_by(ChatMessage.seq.desc())
            .limit(1)
        )
        return found.scalar_one_or_none()

    async def messages_of(
        self,
        session: AsyncSession,
        chat_session_id: uuid.UUID,
        *,
        is_context_read: bool = False,
    ) -> list[ChatMessage]:
        """按序号升序查询会话的全部消息。

        Args: session, chat_session_id, is_context_read（是否仅读上下文）。
        """
        statement = select(ChatMessage).where(
            ChatMessage.session_id == chat_session_id
        )
        if is_context_read:
            statement = statement.where(_for_context(dialect_name_of(session)))
        rows = await session.execute(statement.order_by(ChatMessage.seq.asc()))
        return list(rows.scalars().all())

    async def steps_of(
        self, session: AsyncSession, message_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, list[ChatStep]]:
        """按消息标识批量查询关联步骤并分组。

        Args: session, message_ids。
        """
        if not message_ids:
            return {}
        rows = await session.execute(
            select(ChatStep)
            .where(ChatStep.message_id.in_(message_ids))
            .order_by(ChatStep.message_id.asc(), ChatStep.seq.asc())
        )
        grouped: dict[uuid.UUID, list[ChatStep]] = {}
        for step in rows.scalars().all():
            grouped.setdefault(step.message_id, []).append(step)
        return grouped


session_crud = SessionCrud()
