"""定义整库重嵌任务及其持久审计记录的数据模型。"""

import uuid
from datetime import datetime
from typing import Any, ClassVar

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.schema import conv

from knowledge_server.orm import Base
from lib.db import (
    DialectUniqueIndex,
    UuidPrimaryKeyMixin,
    portable_uuid,
    utc_datetime,
    utc_now,
)
from lib.utils.timeutils import utcnow


class _EagerCreatedAtMixin:
    """为仅含创建时刻的模型启用即时默认值加载与 Python 侧默认时间。"""

    __mapper_args__: ClassVar[dict[str, Any]] = {"eager_defaults": True}


class ReembeddingJob(UuidPrimaryKeyMixin, _EagerCreatedAtMixin, Base):
    """表示可恢复、可取消的整库重嵌任务记录。"""

    __tablename__ = "kb_reembeddings"

    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(), default=utcnow, server_default=utc_now()
    )

    base_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey(
            "knowledge.kb_bases.id",
            ondelete="CASCADE",
            name="fk_reembeddings_base",
        ),
    )
    requested_by: Mapped[uuid.UUID] = mapped_column(portable_uuid())
    requested_ip: Mapped[str | None] = mapped_column(Text)
    request_key_hash: Mapped[str] = mapped_column(String(64))
    target_space_id: Mapped[str] = mapped_column(String(64))
    target_model: Mapped[str] = mapped_column(Text)
    target_dimensions: Mapped[int] = mapped_column(Integer)
    expected_revision: Mapped[int] = mapped_column(BigInteger)
    total_documents: Mapped[int] = mapped_column(Integer)
    total_chunks: Mapped[int] = mapped_column(Integer)
    completed_chunks: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0"
    )
    status: Mapped[str] = mapped_column(String(16))
    traceparent: Mapped[str] = mapped_column(String(128))
    lease_token: Mapped[uuid.UUID | None] = mapped_column(portable_uuid())
    lease_expires_at: Mapped[datetime | None] = mapped_column(utc_datetime())
    finished_at: Mapped[datetime | None] = mapped_column(utc_datetime())
    error_message: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        UniqueConstraint(
            "base_id",
            "requested_by",
            "request_key_hash",
            name="uq_kb_reembedding_request",
        ),
        CheckConstraint(
            "status IN ('pending','running','succeeded','failed','cancelled')",
            name=conv("ck_kb_reembedding_status"),
        ),
        CheckConstraint(
            "target_dimensions > 0 AND expected_revision >= 0 AND "
            "total_documents >= 0 AND completed_chunks >= 0 AND "
            "total_chunks >= completed_chunks",
            name=conv("ck_kb_reembedding_progress"),
        ),
        DialectUniqueIndex(
            "uq_kb_reembeddings_active",
            "base_id",
            postgresql_where=text("status IN ('pending','running')"),
            mysql_expressions=(
                "(CASE WHEN status IN ('pending','running') "
                "THEN base_id ELSE NULL END)",
            ),
        ),
        Index(
            "ix_kb_reembeddings_queue",
            "created_at",
            "id",
            postgresql_where=text("status IN ('pending','running')"),
        ),
        Index(
            "ix_kb_reembeddings_status_created",
            "status",
            "created_at",
            "id",
        ),
    )


class ReembeddingAudit(UuidPrimaryKeyMixin, _EagerCreatedAtMixin, Base):
    """表示整库重嵌任务的关键操作审计记录。"""

    __tablename__ = "kb_reembedding_audits"

    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(), default=utcnow, server_default=utc_now()
    )

    base_id: Mapped[uuid.UUID] = mapped_column(portable_uuid())
    job_id: Mapped[uuid.UUID] = mapped_column(portable_uuid())
    actor_id: Mapped[uuid.UUID] = mapped_column(portable_uuid())
    action: Mapped[str] = mapped_column(String(16))
    source_ip: Mapped[str | None] = mapped_column(Text)
    prior_space_id: Mapped[str | None] = mapped_column(String(64))
    prior_generation_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid()
    )
    trace_id: Mapped[str] = mapped_column(String(32))

    __table_args__ = (
        UniqueConstraint("job_id", "action", name="uq_kb_reembedding_audit"),
        CheckConstraint(
            "action IN ('requested','cancelled','succeeded','failed')",
            name=conv("ck_kb_reembedding_audit_action"),
        ),
    )
