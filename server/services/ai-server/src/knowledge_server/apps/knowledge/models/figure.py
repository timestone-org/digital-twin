"""定义文档图表元数据及知识块与图表关联的数据模型。"""

import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.orm import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    json_object_default,
    portable_json,
    portable_uuid,
)

OBJECT_KEY_MAX_LENGTH = 512  # 对象键最大长度
MEDIA_TYPE_MAX_LENGTH = 128  # 媒体类型最大长度
CAPTION_MAX_LENGTH = 1000  # 图注最大长度
HASH_LENGTH = 64  # 内容摘要长度

FIGURE_KINDS = ("image", "table")  # 支持的图表类型


class KnowledgeFigure(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示从文档中解析出的插图或表格截图元数据。"""

    __tablename__ = "kb_document_figures"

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
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    page: Mapped[int | None] = mapped_column(Integer, nullable=True)
    bbox_json: Mapped[dict[str, int]] = mapped_column(
        portable_json(), nullable=False, server_default=json_object_default()
    )
    caption: Mapped[str] = mapped_column(
        String(CAPTION_MAX_LENGTH), nullable=False, server_default=""
    )
    object_key: Mapped[str] = mapped_column(
        String(OBJECT_KEY_MAX_LENGTH), nullable=False
    )
    media_type: Mapped[str] = mapped_column(
        String(MEDIA_TYPE_MAX_LENGTH), nullable=False, server_default=""
    )
    byte_size: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default="0"
    )
    content_hash: Mapped[str] = mapped_column(
        String(HASH_LENGTH), nullable=False
    )

    __table_args__ = (
        CheckConstraint("kind IN ('image', 'table')", name="kind_known"),
        CheckConstraint("ordinal >= 0", name="ordinal_non_negative"),
        CheckConstraint("page IS NULL OR page >= 1", name="page_positive"),
        CheckConstraint("length(object_key) > 0", name="key_present"),
        CheckConstraint("length(content_hash) = 64", name="hash_sized"),
        UniqueConstraint(
            "document_id", "ordinal", name="uq_kb_document_figures_ordinal"
        ),
        UniqueConstraint(
            "document_id", "content_hash", name="uq_kb_document_figures_hash"
        ),
        Index("ix_kb_document_figures_document", "document_id"),
    )


class KnowledgeChunkFigure(Base):
    """表示知识块与文档图表之间的引用关联记录。"""

    __tablename__ = "kb_chunk_figures"

    chunk_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("kb_chunks.id", ondelete="CASCADE"),
        primary_key=True,
    )
    figure_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("kb_document_figures.id", ondelete="CASCADE"),
        primary_key=True,
    )
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)

    __table_args__ = (
        CheckConstraint("ordinal >= 0", name="ordinal_non_negative"),
        Index("ix_kb_chunk_figures_figure", "figure_id"),
    )
