"""定义知识来源数据模型，表示知识库下的来源实例。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.orm import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    json_object_default,
    portable_json,
    portable_uuid,
    text_default,
    utc_datetime,
)

KIND_MAX_LENGTH = 32  # 来源类型最大长度
NAME_MAX_LENGTH = 120  # 来源名称最大长度
CURSOR_MAX_LENGTH = 512  # 同步游标最大长度

KINDS = ("upload", "platform")  # 支持的来源类型


class KnowledgeSource(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示知识库下的单条来源配置与同步状态记录。"""

    __tablename__ = "kb_sources"

    base_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("kb_bases.id", ondelete="CASCADE"),
        nullable=False,
    )
    kind: Mapped[str] = mapped_column(String(KIND_MAX_LENGTH), nullable=False)
    name: Mapped[str] = mapped_column(String(NAME_MAX_LENGTH), nullable=False)
    config_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, server_default=json_object_default()
    )
    sync_cursor: Mapped[str | None] = mapped_column(
        String(CURSOR_MAX_LENGTH), nullable=True
    )
    detached_at: Mapped[datetime | None] = mapped_column(utc_datetime())
    last_synced_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    last_error: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("")
    )

    __table_args__ = (
        CheckConstraint("kind IN ('upload', 'platform')", name="kind_known"),
        CheckConstraint("length(name) > 0", name="name_present"),
        Index("ix_kb_sources_base", "base_id"),
    )
