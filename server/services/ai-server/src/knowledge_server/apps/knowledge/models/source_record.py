"""定义来源记录与当前及待发布文档版本关联的数据模型。"""

import uuid

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.orm import Base
from lib.db import TimestampMixin, UuidPrimaryKeyMixin, portable_uuid


class KnowledgeSourceRecord(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示外部来源记录及其关联的当前与待发布文档版本。"""

    __tablename__ = "kb_source_records"

    source_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey(
            "kb_sources.id",
            name="fk_kb_source_records_source",
            ondelete="CASCADE",
        ),
    )
    record_key_hash: Mapped[str] = mapped_column(String(64))
    record_key: Mapped[str] = mapped_column(Text)
    current_document_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey(
            "kb_documents.id",
            name="fk_kb_source_records_current",
            ondelete="SET NULL",
        ),
    )
    pending_document_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey(
            "kb_documents.id",
            name="fk_kb_source_records_pending",
            ondelete="SET NULL",
        ),
    )

    __table_args__ = (
        UniqueConstraint(
            "source_id", "record_key_hash", name="uq_kb_source_records_identity"
        ),
        CheckConstraint(
            "length(record_key_hash) = 64 AND length(record_key) > 0",
            name="record_key",
        ),
        Index("ix_kb_source_records_current_document", "current_document_id"),
        Index("ix_kb_source_records_pending_document", "pending_document_id"),
    )
