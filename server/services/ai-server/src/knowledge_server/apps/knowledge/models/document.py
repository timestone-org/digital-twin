"""定义知识文档数据模型，表示来源中的单个内容条目。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.orm import Base
from lib.db import TimestampMixin, UuidPrimaryKeyMixin

TITLE_MAX_LENGTH = 300  # 文档标题最大长度
MEDIA_TYPE_MAX_LENGTH = 128  # 媒体类型最大长度
OBJECT_KEY_MAX_LENGTH = 512  # 对象键最大长度
EXTERNAL_REF_MAX_LENGTH = 512  # 外部标识最大长度
STATUS_MAX_LENGTH = 16  # 文档状态最大长度
HASH_LENGTH = 64  # 内容摘要长度

STATUSES = (  # 文档摄取状态集合
    "pending",
    "parsing",
    "chunking",
    "embedding",
    "indexing",
    "ready",
    "failed",
)


class KnowledgeDocument(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示知识库中单条文档的元数据与摄取状态记录。"""

    __tablename__ = "kb_documents"

    base_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("kb_bases.id", ondelete="CASCADE"),
        nullable=False,
    )
    source_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("kb_sources.id", ondelete="CASCADE"),
        nullable=False,
    )
    external_ref: Mapped[str] = mapped_column(
        String(EXTERNAL_REF_MAX_LENGTH), nullable=False
    )
    title: Mapped[str] = mapped_column(String(TITLE_MAX_LENGTH), nullable=False)
    media_type: Mapped[str] = mapped_column(
        String(MEDIA_TYPE_MAX_LENGTH), nullable=False, server_default=""
    )
    object_key: Mapped[str] = mapped_column(
        String(OBJECT_KEY_MAX_LENGTH), nullable=False, server_default=""
    )
    byte_size: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default="0"
    )
    content_hash: Mapped[str] = mapped_column(
        String(HASH_LENGTH), nullable=False
    )
    ingest_generation: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    status: Mapped[str] = mapped_column(
        String(STATUS_MAX_LENGTH), nullable=False, server_default="pending"
    )
    failure_reason: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )
    chunk_count: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default="0"
    )
    source_revision_state: Mapped[str | None] = mapped_column(String(16))
    embedding_deferred: Mapped[bool | None] = mapped_column(Boolean)
    ready_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'parsing', 'chunking', 'embedding', "
            "'indexing', 'ready', 'failed')",
            name="status_known",
        ),
        CheckConstraint(
            "source_revision_state IN ('current','pending','historical')",
            name="source_revision_state",
        ),
        CheckConstraint("length(title) > 0", name="title_present"),
        CheckConstraint("length(content_hash) = 64", name="hash_sized"),
        CheckConstraint("byte_size >= 0", name="size_non_negative"),
        UniqueConstraint(
            "base_id", "content_hash", name="uq_kb_documents_hash"
        ),
        Index("ix_kb_documents_base_status", "base_id", "status"),
        Index("ix_kb_documents_source", "source_id"),
    )
