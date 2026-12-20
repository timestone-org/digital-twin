"""定义点位语义向量及其索引状态 ORM 模型。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Double,
    ForeignKeyConstraint,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin
from lib.utils.ids import uuid7
from platform_server.apps.collect.models.base import Base


class CollectPointEmbedding(TimestampMixin, Base):
    """点位归一化语义向量表模型。"""

    __tablename__ = "collect_point_embeddings"

    point_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True
    )
    content_hash: Mapped[str] = mapped_column(Text, nullable=False)
    model_signature: Mapped[str] = mapped_column(Text, nullable=False)
    embedding: Mapped[list[float] | None] = mapped_column(
        ARRAY[float](Double()), nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["point_id"],
            ["platform.collect_points.id"],
            name="fk_collect_point_embeddings_point_id",
            ondelete="CASCADE",
        ),
    )


class CollectPointEmbeddingState(TimestampMixin, Base):
    """点位语义索引活动空间状态与重建代次表模型。"""

    __tablename__ = "collect_point_embedding_states"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid7
    )
    scope: Mapped[str] = mapped_column(
        Text, nullable=False, server_default="default", default="default"
    )
    active_signature: Mapped[str | None] = mapped_column(Text, nullable=True)
    active_provider_name: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    active_model_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    active_dimensions: Mapped[int | None] = mapped_column(
        Integer, nullable=True
    )
    active_purpose: Mapped[str | None] = mapped_column(Text, nullable=True)
    rebuild_epoch: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0"), default=0
    )
    rebuild_requested_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    rebuild_requested_by: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )

    __table_args__ = (
        UniqueConstraint(
            "scope", name="uq_collect_point_embedding_states_scope"
        ),
        CheckConstraint(
            "scope = 'default'",
            name="ck_collect_point_embedding_states_scope",
        ),
        CheckConstraint(
            "rebuild_epoch >= 0",
            name="ck_collect_point_embedding_states_epoch",
        ),
    )
