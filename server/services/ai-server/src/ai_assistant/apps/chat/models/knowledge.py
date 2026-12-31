"""定义助手长期记忆知识块的数据模型（ADR-0030）。"""

from sqlalchemy import (
    CheckConstraint,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
)
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.orm import Mapped, mapped_column

from ai_assistant.apps.chat.models.base import Base
from lib.db import DialectSql, TimestampMixin, UuidPrimaryKeyMixin

_BODY_TEXT = (
    Text()
    .with_variant(  # MySQL 侧宽文本列避免 64KiB 截断
        mysql_dialect.MEDIUMTEXT(), "mysql"
    )
    .with_variant(mysql_dialect.MEDIUMTEXT(), "mariadb")
)

SCOPE_MAX_LENGTH = 16  # 知识作用域字段最大长度
OWNER_MAX_LENGTH = 128  # 归属者标识字段最大长度
TITLE_MAX_LENGTH = 200  # 知识标题字段最大长度
EMBEDDING_MODEL_MAX_LENGTH = 128  # 嵌入模型名字段最大长度


class KnowledgeChunk(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """助手持久化的单条长期记忆知识块。"""

    __tablename__ = "knowledge_chunks"

    scope: Mapped[str] = mapped_column(String(SCOPE_MAX_LENGTH), nullable=False)
    owner_id: Mapped[str] = mapped_column(
        String(OWNER_MAX_LENGTH), nullable=False
    )
    title: Mapped[str] = mapped_column(String(TITLE_MAX_LENGTH), nullable=False)
    body: Mapped[str] = mapped_column(_BODY_TEXT, nullable=False)
    embedding: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    embedding_model: Mapped[str | None] = mapped_column(
        String(EMBEDDING_MODEL_MAX_LENGTH), nullable=True
    )
    dimensions: Mapped[int | None] = mapped_column(Integer, nullable=True)
    embedding_space_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    embedding_checksum: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint(
            "scope IN ('user', 'project')",
            name="scope_known",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=f"length(title) <= {TITLE_MAX_LENGTH}",
                mysql=f"char_length(title) <= {TITLE_MAX_LENGTH}",
            ),
            name="title_sized",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="length(owner_id) > 0",
                mysql="char_length(owner_id) > 0",
            ),
            name="owner_present",
        ),
        Index("ix_knowledge_chunks_owner", "scope", "owner_id"),
    )
