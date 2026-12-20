"""定义知识块数据模型，表示检索与引用的最小内容单元。"""

import uuid
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.orm import Base
from lib.db import TimestampMixin, UuidPrimaryKeyMixin

HEADING_MAX_LENGTH = 500  # 标题路径最大长度


class KnowledgeChunk(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示文档切分后的单个知识块记录。"""

    __tablename__ = "kb_chunks"

    base_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("kb_bases.id", ondelete="CASCADE"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("kb_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    locator_json: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default="{}"
    )
    heading_path: Mapped[str] = mapped_column(
        String(HEADING_MAX_LENGTH), nullable=False, server_default=""
    )
    token_count: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default="0"
    )

    __table_args__ = (
        CheckConstraint("ordinal >= 0", name="ordinal_non_negative"),
        CheckConstraint("length(text) > 0", name="text_present"),
        UniqueConstraint("document_id", "ordinal", name="uq_kb_chunks_ordinal"),
        Index("ix_kb_chunks_base", "base_id"),
        Index("ix_kb_chunks_document", "document_id"),
    )
