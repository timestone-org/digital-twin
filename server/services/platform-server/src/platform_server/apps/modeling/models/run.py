"""运行表与节点级执行表定义（docs/MODELING_DESIGN.md §4.2 与 §4.3）。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import UuidPrimaryKeyMixin
from platform_server.apps.modeling.models.base import (
    Base,
    CreatedAtMixin,
    EagerDefaultsMixin,
)
from platform_server.apps.modeling.protocols import (
    ACTIVE_RUN_STATUSES,
    NODE_RUN_STATUSES,
    RUN_STATUSES,
    RUN_TRIGGERS,
    sql_values,
)

MAX_ERROR_TEXT_LENGTH = 8_192  # 失败原因与堆栈文本截断长度

# 在途运行状态 SQL 条件
_ACTIVE_STATUS_CLAUSE = f"status IN ({sql_values(ACTIVE_RUN_STATUSES)})"


class ModelingRun(UuidPrimaryKeyMixin, CreatedAtMixin, Base):
    """一次流水线运行记录，创建时冻结图快照。"""

    __tablename__ = "modeling_runs"

    pipeline_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    status: Mapped[str] = mapped_column(Text, nullable=False)
    graph_snapshot: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False
    )
    trigger: Mapped[str] = mapped_column(Text, nullable=False)
    cancel_requested: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    is_keeping_frames: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    heartbeat_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    attempt: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    row_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    source_truncated: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    source_latest_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True)
    )
    promotion_validation: Mapped[dict[str, object] | None] = mapped_column(
        JSONB
    )
    error_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    auto_publish: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    publication_status: Mapped[str | None] = mapped_column(Text, nullable=True)
    publication_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    dispatch_after: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    traceparent: Mapped[str | None] = mapped_column(Text, nullable=True)
    publication_expected_revision: Mapped[int | None] = mapped_column(
        Integer, nullable=True
    )
    publication_deployment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True, index=True
    )

    __table_args__ = (
        Index(
            "ix_modeling_runs_dispatch_after",
            "dispatch_after",
            "id",
            postgresql_where=text(
                "status = 'pending' OR (status = 'cancelling' AND attempt = 0)"
            ),
        ),
        ForeignKeyConstraint(
            ["publication_deployment_id"],
            ["platform.modeling_deployments.id"],
            name="fk_modeling_runs_publication_deployment_id",
            ondelete="SET NULL",
            use_alter=True,
        ),
        ForeignKeyConstraint(
            ["pipeline_id"],
            ["platform.modeling_pipelines.id"],
            name="fk_modeling_runs_pipeline_id",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            f"status IN ({sql_values(RUN_STATUSES)})", name="status_known"
        ),
        CheckConstraint(
            f"trigger IN ({sql_values(RUN_TRIGGERS)})", name="trigger_known"
        ),
        CheckConstraint(
            "jsonb_typeof(graph_snapshot) = 'object'",
            name="graph_snapshot_is_an_object",
        ),
        CheckConstraint("attempt >= 0", name="attempt_nonnegative"),
        CheckConstraint(
            "duration_ms IS NULL OR duration_ms >= 0",
            name="duration_nonnegative",
        ),
        CheckConstraint(
            "row_count IS NULL OR row_count >= 0", name="row_count_nonnegative"
        ),
        Index(
            "uq_modeling_runs_one_active_per_pipeline",
            "pipeline_id",
            unique=True,
            postgresql_where=text(_ACTIVE_STATUS_CLAUSE),
        ),
        Index(
            "ix_modeling_runs_pipeline_id_created_at",
            "pipeline_id",
            text("created_at DESC"),
        ),
        Index(
            "ix_modeling_runs_pipeline_created_id",
            "pipeline_id",
            "created_at",
            "id",
        ),
    )


class ModelingNodeRun(UuidPrimaryKeyMixin, EagerDefaultsMixin, Base):
    """一次运行中单个节点的执行记录与产物元数据。"""

    __tablename__ = "modeling_node_runs"

    run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    node_id: Mapped[str] = mapped_column(Text, nullable=False)
    operator: Mapped[str] = mapped_column(Text, nullable=False)
    alias: Mapped[str | None] = mapped_column(Text, nullable=True)
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    fitted_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    io_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    artifact_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    frames_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    report_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    preview_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    preview_truncated: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["run_id"],
            ["platform.modeling_runs.id"],
            name="fk_modeling_node_runs_run_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint("run_id", "node_id"),
        Index("ix_modeling_node_runs_run_id_ordinal", "run_id", "ordinal"),
        CheckConstraint(
            f"status IN ({sql_values(NODE_RUN_STATUSES)})", name="status_known"
        ),
        CheckConstraint("length(node_id) > 0", name="node_id_nonempty"),
        CheckConstraint("ordinal >= 0", name="ordinal_nonnegative"),
        CheckConstraint(
            "duration_ms IS NULL OR duration_ms >= 0",
            name="duration_nonnegative",
        ),
    )
