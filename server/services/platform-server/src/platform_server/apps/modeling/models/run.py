"""运行表与节点级执行表定义（docs/MODELING_DESIGN.md §4.2 与 §4.3）。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    DialectUniqueIndex,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
    portable_uuid,
    utc_datetime,
)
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
        portable_uuid(), nullable=False
    )
    status: Mapped[str] = mapped_column(portable_key_string(32), nullable=False)
    graph_snapshot: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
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
        utc_datetime(), nullable=True
    )
    attempt: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    started_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    row_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    source_truncated: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    source_latest_at: Mapped[datetime | None] = mapped_column(utc_datetime())
    promotion_validation: Mapped[dict[str, object] | None] = mapped_column(
        portable_json()
    )
    error_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    auto_publish: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    publication_status: Mapped[str | None] = mapped_column(Text, nullable=True)
    publication_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    dispatch_after: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    traceparent: Mapped[str | None] = mapped_column(Text, nullable=True)
    publication_expected_revision: Mapped[int | None] = mapped_column(
        Integer, nullable=True
    )
    publication_deployment_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True, index=True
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
            DialectSql(
                postgresql=f"trigger IN ({sql_values(RUN_TRIGGERS)})",
                mysql=f"`trigger` IN ({sql_values(RUN_TRIGGERS)})",
            ),
            name="trigger_known",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(graph_snapshot) = 'object'",
                mysql="JSON_TYPE(graph_snapshot) = 'OBJECT'",
            ),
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
        DialectUniqueIndex(
            "uq_modeling_runs_one_active_per_pipeline",
            "pipeline_id",
            postgresql_where=text(_ACTIVE_STATUS_CLAUSE),
            mysql_expressions=(
                f"(CASE WHEN {_ACTIVE_STATUS_CLAUSE} "
                "THEN pipeline_id ELSE NULL END)",
            ),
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
        Index(
            "ix_modeling_runs_status_dispatch_id",
            "status",
            "dispatch_after",
            "id",
        ),
        Index("ix_modeling_runs_pipeline_status", "pipeline_id", "status"),
        Index("ix_modeling_runs_status_heartbeat", "status", "heartbeat_at"),
        Index(
            "ix_modeling_runs_status_created_id",
            "status",
            "created_at",
            "id",
        ),
    )


class ModelingNodeRun(UuidPrimaryKeyMixin, EagerDefaultsMixin, Base):
    """一次运行中单个节点的执行记录与产物元数据。"""

    __tablename__ = "modeling_node_runs"

    run_id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), nullable=False)
    node_id: Mapped[str] = mapped_column(
        portable_key_string(255), nullable=False
    )
    operator: Mapped[str] = mapped_column(Text, nullable=False)
    alias: Mapped[str | None] = mapped_column(Text, nullable=True)
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    fitted_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    io_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    artifact_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    frames_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    report_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    preview_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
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
