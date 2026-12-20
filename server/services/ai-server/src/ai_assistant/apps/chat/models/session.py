"""定义助手对话会话的数据模型。"""

import uuid
from typing import Any

from sqlalchemy import Boolean, CheckConstraint, Integer, String, Text, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from ai_assistant.apps.chat.enums import SURFACE_KINDS, sql_values
from ai_assistant.apps.chat.models.base import Base
from lib.db import TimestampMixin, UuidPrimaryKeyMixin

TITLE_MAX_LENGTH = 200  # 会话标题字段最大长度
SURFACE_KIND_MAX_LENGTH = 32  # 工作面种类字段最大长度
SURFACE_REF_MAX_LENGTH = 128  # 工作面引用标识字段最大长度
EFFORT_MAX_LENGTH = 16  # 推理档位字段最大长度


class ChatSession(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """单次对话会话，支持归档并保留历史记录。"""

    __tablename__ = "chat_sessions"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    title: Mapped[str] = mapped_column(
        String(TITLE_MAX_LENGTH), nullable=False, server_default=text("''")
    )
    surface_kind: Mapped[str] = mapped_column(
        String(SURFACE_KIND_MAX_LENGTH), nullable=False
    )
    surface_ref: Mapped[str | None] = mapped_column(
        String(SURFACE_REF_MAX_LENGTH), nullable=True
    )
    is_archived: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    row_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    plan_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    summary_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    model_profile: Mapped[str | None] = mapped_column(Text, nullable=True)
    reasoning_effort: Mapped[str | None] = mapped_column(
        String(EFFORT_MAX_LENGTH), nullable=True
    )

    __table_args__ = (
        CheckConstraint(
            f"surface_kind IN ({sql_values(SURFACE_KINDS)})",
            name="surface_kind_known",
        ),
        CheckConstraint("row_version >= 1", name="row_version_positive"),
        CheckConstraint(
            f"length(title) <= {TITLE_MAX_LENGTH}", name="title_sized"
        ),
    )
