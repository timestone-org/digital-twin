"""提供会话、消息与步骤的数据访问能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import Select, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.models import ChatMessage, ChatSession, ChatStep
from lib.db import CrudBase, utc_now

# 默认会话列表排序（末位为唯一键）
DEFAULT_ORDER = (ChatSession.updated_at.desc(), ChatSession.id.asc())


class SessionCrud(CrudBase[ChatSession]):
    """提供会话及其关联消息、步骤的数据访问接口。"""

    def __init__(self) -> None:
        """初始化会话数据访问对象。"""
        super().__init__(ChatSession)

    @staticmethod
    def build_query(
        *,
        owner_id: uuid.UUID | None,
        surface_kind: str | None,
        is_archived: bool | None,
    ) -> Select[tuple[ChatSession]]:
        """按归属与过滤条件构造会话列表查询。

        Args: owner_id, surface_kind, is_archived。
        """
        statement = select(ChatSession)
        if owner_id is not None:
            statement = statement.where(ChatSession.user_id == owner_id)
        if surface_kind is not None:
            statement = statement.where(
                ChatSession.surface_kind == surface_kind
            )
        if is_archived is not None:
            statement = statement.where(ChatSession.is_archived == is_archived)
        return statement.order_by(*DEFAULT_ORDER)

    async def lock_session(
        self, session: AsyncSession, chat_session_id: uuid.UUID
    ) -> ChatSession | None:
        """锁定并读取指定会话记录。

        Args: session, chat_session_id。
        """
        statement = (
            select(ChatSession)
            .where(ChatSession.id == chat_session_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return (await session.execute(statement)).scalar_one_or_none()

    async def touch_session(
        self, session: AsyncSession, chat_session_id: uuid.UUID
    ) -> None:
        """更新指定会话的活跃时间戳。

        Args: session, chat_session_id。
        """
        await session.execute(
            update(ChatSession)
            .where(ChatSession.id == chat_session_id)
            .values(updated_at=utc_now())
        )

    async def messages_of(
        self, session: AsyncSession, chat_session_id: uuid.UUID
    ) -> list[ChatMessage]:
        """按序号升序读取会话的全部消息。

        Args: session, chat_session_id。
        """
        rows = await session.execute(
            select(ChatMessage)
            .where(ChatMessage.session_id == chat_session_id)
            .order_by(ChatMessage.seq.asc())
        )
        return list(rows.scalars().all())

    async def steps_of(
        self, session: AsyncSession, message_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, list[ChatStep]]:
        """按消息批量读取关联步骤并按消息分组。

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
