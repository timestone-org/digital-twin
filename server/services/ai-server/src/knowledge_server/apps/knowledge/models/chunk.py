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
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.orm import Base
from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    json_object_default,
    portable_json,
    portable_uuid,
)

HEADING_MAX_LENGTH = 500  # 标题路径最大长度
_CHUNK_TEXT = (  # MySQL 侧宽文本列避免 64KiB 截断
    Text()
    .with_variant(mysql_dialect.MEDIUMTEXT(), "mysql")
    .with_variant(mysql_dialect.MEDIUMTEXT(), "mariadb")
)


class KnowledgeChunk(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示文档切分后的单个知识块记录。"""

    __tablename__ = "kb_chunks"

    base_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("kb_bases.id", ondelete="CASCADE"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("kb_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(_CHUNK_TEXT, nullable=False)
    locator_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, server_default=json_object_default()
    )
    heading_path: Mapped[str] = mapped_column(
        String(HEADING_MAX_LENGTH), nullable=False, server_default=""
    )
    token_count: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default="0"
    )

    __table_args__ = (
        CheckConstraint("ordinal >= 0", name="ordinal_non_negative"),
        CheckConstraint(
            DialectSql(
                postgresql="length(text) > 0",
                mysql="char_length(text) > 0",
            ),
            name="text_present",
        ),
        UniqueConstraint("document_id", "ordinal", name="uq_kb_chunks_ordinal"),
        Index("ix_kb_chunks_base", "base_id"),
        Index("ix_kb_chunks_document", "document_id"),
    )
