"""定义回合内模型调用与工具执行步骤的数据模型。"""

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

from ai_assistant.apps.chat.enums import STEP_KINDS, STEP_STATES, sql_values
from ai_assistant.apps.chat.models.base import Base
from lib.db import TimestampMixin, UuidPrimaryKeyMixin

KIND_MAX_LENGTH = 16  # 步骤种类字段最大长度
STATE_MAX_LENGTH = 16  # 步骤状态字段最大长度
NAME_MAX_LENGTH = 64  # 步骤名称字段最大长度


class ChatStep(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """回合内的单个执行步骤，在消息内按连续序号排列。"""

    __tablename__ = "chat_steps"

    message_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(KIND_MAX_LENGTH), nullable=False)
    name: Mapped[str] = mapped_column(String(NAME_MAX_LENGTH), nullable=False)
    state: Mapped[str] = mapped_column(String(STATE_MAX_LENGTH), nullable=False)
    input_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    output_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    ended_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["message_id"],
            ["assistant.chat_messages.id"],
            name="fk_chat_steps_message_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "message_id", "seq", name="uq_chat_steps_message_id_seq"
        ),
        Index("ix_chat_steps_message_id", "message_id"),
        CheckConstraint(
            f"kind IN ({sql_values(STEP_KINDS)})", name="kind_known"
        ),
        CheckConstraint(
            f"state IN ({sql_values(STEP_STATES)})", name="state_known"
        ),
        CheckConstraint("seq >= 1", name="seq_positive"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
    )
