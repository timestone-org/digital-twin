"""定义对话回合步骤表模型。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.apps.chat.enums import STEP_KINDS, STEP_STATES, sql_values
from knowledge_server.orm import Base
from knowledge_server.settings import DB_SCHEMA
from lib.db import TimestampMixin, UuidPrimaryKeyMixin

KIND_MAX_LENGTH = 16  # 步骤类型最大长度
STATE_MAX_LENGTH = 16  # 步骤状态最大长度
NAME_MAX_LENGTH = 64  # 步骤名称最大长度


class ChatStep(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示对话回合中的单次模型调用或工具执行步骤。"""

    __tablename__ = "kb_chat_steps"

    message_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(KIND_MAX_LENGTH), nullable=False)
    # 模型名或工具名
    name: Mapped[str] = mapped_column(String(NAME_MAX_LENGTH), nullable=False)
    state: Mapped[str] = mapped_column(String(STATE_MAX_LENGTH), nullable=False)
    # 步骤输入摘要
    input_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    output_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    # 步骤失败原因
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 步骤开始时间，未知时为空
    started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # 步骤结束时间，未知时为空
    ended_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["message_id"],
            [f"{DB_SCHEMA}.kb_chat_messages.id"],
            name="fk_kb_chat_steps_message_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "message_id", "seq", name="uq_kb_chat_steps_message_id_seq"
        ),
        Index("ix_kb_chat_steps_message_id", "message_id"),
        CheckConstraint(
            f"kind IN ({sql_values(STEP_KINDS)})", name="kind_known"
        ),
        CheckConstraint(
            f"state IN ({sql_values(STEP_STATES)})", name="state_known"
        ),
        CheckConstraint("seq >= 1", name="seq_positive"),
    )
