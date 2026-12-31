"""定义知识库数据模型，管理共享检索配置与嵌入空间归属。"""

import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.orm import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_uuid,
    text_default,
)

NAME_MAX_LENGTH = 120  # 知识库名称最大长度
DESCRIPTION_MAX_LENGTH = 1_000  # 知识库描述最大长度
EMBEDDING_MODEL_MAX_LENGTH = 128  # 嵌入模型名最大长度
STRATEGY_MAX_LENGTH = 32  # 检索策略名最大长度

STRATEGIES = ("naive", "hybrid", "agentic")  # 支持的检索策略


class KnowledgeBase(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一个独立知识库及其默认检索与向量配置。"""

    __tablename__ = "kb_bases"

    name: Mapped[str] = mapped_column(String(NAME_MAX_LENGTH), nullable=False)
    description: Mapped[str] = mapped_column(
        String(DESCRIPTION_MAX_LENGTH), nullable=False, server_default=""
    )
    embedding_model: Mapped[str | None] = mapped_column(
        String(EMBEDDING_MODEL_MAX_LENGTH), nullable=True
    )
    dimensions: Mapped[int | None] = mapped_column(Integer, nullable=True)
    embedding_space_id: Mapped[str | None] = mapped_column(String(64))
    active_embedding_generation_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey(
            "knowledge.kb_reembeddings.id",
            name="fk_kb_bases_active_generation",
            ondelete="SET NULL",
            use_alter=True,
        ),
    )
    content_revision: Mapped[int | None] = mapped_column(BigInteger)
    retrieval_strategy: Mapped[str] = mapped_column(
        String(STRATEGY_MAX_LENGTH), nullable=False, server_default="hybrid"
    )
    owner_id: Mapped[str] = mapped_column(String(128), nullable=False)
    notes: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("")
    )

    __table_args__ = (
        CheckConstraint("length(name) > 0", name="name_present"),
        CheckConstraint("length(owner_id) > 0", name="owner_present"),
        CheckConstraint(
            "retrieval_strategy IN ('naive', 'hybrid', 'agentic')",
            name="strategy_known",
        ),
        CheckConstraint(
            "dimensions IS NULL OR dimensions > 0", name="dimensions_positive"
        ),
    )
