"""定义会话消息的数据模型。"""

import uuid
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from ai_assistant.apps.chat.enums import MESSAGE_ROLES, sql_values
from ai_assistant.apps.chat.models.base import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_uuid,
)

ROLE_MAX_LENGTH = 16  # 消息角色字段最大长度


class ChatMessage(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """单条会话消息，在会话内按连续序号排列。"""

    __tablename__ = "chat_messages"

    session_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    role: Mapped[str] = mapped_column(String(ROLE_MAX_LENGTH), nullable=False)
    content_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )
    usage_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["session_id"],
            ["assistant.chat_sessions.id"],
            name="fk_chat_messages_session_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "session_id", "seq", name="uq_chat_messages_session_id_seq"
        ),
        Index("ix_chat_messages_session_id", "session_id"),
        CheckConstraint(
            f"role IN ({sql_values(MESSAGE_ROLES)})", name="role_known"
        ),
        CheckConstraint("seq >= 1", name="seq_positive"),
    )
