"""定义对话会话表模型。"""

import uuid
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.orm import Base
from lib.db import TimestampMixin, UuidPrimaryKeyMixin

TITLE_MAX_LENGTH = 200  # 标题字段最大长度


class ChatSession(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示用户发起的一次多轮知识库对话会话。"""

    __tablename__ = "kb_chat_sessions"

    # 归属用户标识
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    # 会话标题，未生成时为空
    title: Mapped[str] = mapped_column(
        String(TITLE_MAX_LENGTH), nullable=False, server_default=text("''")
    )
    is_archived: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    # 检索知识库范围标识列表，为空表示全部知识库
    base_scope_ids: Mapped[list[uuid.UUID] | None] = mapped_column(
        ARRAY(UUID(as_uuid=True)), nullable=True
    )
    # 并发控制行版本号
    row_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )
    # 最近一次回合失败原因
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 历史对话摘要内容
    summary_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )

    __table_args__ = (
        # 按用户与更新时间查询的复合索引
        Index("ix_kb_chat_sessions_user_updated", "user_id", "updated_at"),
        CheckConstraint(
            "base_scope_ids IS NULL OR array_length(base_scope_ids, 1) >= 1",
            name="scope_not_empty",
        ),
    )
