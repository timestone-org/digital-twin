"""定义对话消息表模型。"""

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

from knowledge_server.apps.chat.enums import MESSAGE_ROLES, sql_values
from knowledge_server.orm import Base
from knowledge_server.settings import DB_SCHEMA
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_uuid,
)

ROLE_MAX_LENGTH = 16  # 角色字段最大长度
FAILED_QUESTION_KEY = "turn_failed"  # 失败提问标记键


class ChatMessage(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一次对话中的单条消息。"""

    __tablename__ = "kb_chat_messages"

    session_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    # 会话内顺序序号
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    role: Mapped[str] = mapped_column(String(ROLE_MAX_LENGTH), nullable=False)
    # 消息内容，结构随角色区分
    content_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )
    # 令牌用量统计，未知时为空
    usage_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    # 回答引用的依据列表
    citations_json: Mapped[list[Any] | None] = mapped_column(
        portable_json(), nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["session_id"],
            [f"{DB_SCHEMA}.kb_chat_sessions.id"],
            name="fk_kb_chat_messages_session_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "session_id", "seq", name="uq_kb_chat_messages_session_id_seq"
        ),
        Index("ix_kb_chat_messages_session_id", "session_id"),
        CheckConstraint(
            f"role IN ({sql_values(MESSAGE_ROLES)})", name="role_known"
        ),
        CheckConstraint("seq >= 1", name="seq_positive"),
    )
