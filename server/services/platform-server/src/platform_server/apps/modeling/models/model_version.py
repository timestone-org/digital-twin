"""模型版本表定义，记录运行发布后不可变的可服务版本（§4.4）。"""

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
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    UuidPrimaryKeyMixin,
    json_object_default,
    portable_json,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.modeling.models.base import Base, CreatedAtMixin
from platform_server.apps.modeling.protocols import (
    SERVING_CHANNELS,
    TRAINED_MODEL_TASKS,
    sql_values,
)


class ModelVersionFields(UuidPrimaryKeyMixin, CreatedAtMixin):
    """模型版本通用字段；按 (pipeline_id, version) 唯一。"""

    pipeline_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    run_id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    algo: Mapped[str] = mapped_column(Text, nullable=False)
    task: Mapped[str] = mapped_column(Text, nullable=False)
    servable: Mapped[bool] = mapped_column(Boolean, nullable=False)
    serving_channel: Mapped[str] = mapped_column(Text, nullable=False)
    unservable_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    serving_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )
    feature_keys: Mapped[list[Any]] = mapped_column(
        portable_json(), nullable=False
    )
    signature_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, server_default=json_object_default()
    )
    target_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    metrics_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )
    fingerprint_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    folder_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    archived_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    created_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)


class ModelingModelVersion(ModelVersionFields, Base):
    """已发布的训练模型版本。"""

    __tablename__ = "modeling_model_versions"

    __table_args__ = (
        ForeignKeyConstraint(
            ["pipeline_id"],
            ["platform.modeling_pipelines.id"],
            name="fk_modeling_model_versions_pipeline_id",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["run_id"],
            ["platform.modeling_runs.id"],
            name="fk_modeling_model_versions_run_id",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["folder_id"],
            ["platform.modeling_version_folders.id"],
            name="fk_modeling_model_versions_folder_id",
            ondelete="SET NULL",
        ),
        Index("ix_modeling_model_versions_folder_id", "folder_id"),
        UniqueConstraint("run_id"),
        UniqueConstraint("pipeline_id", "version"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint("length(algo) > 0", name="algo_nonempty"),
        CheckConstraint("length(target_key) > 0", name="target_key_nonempty"),
        CheckConstraint(
            "(task = 'anomaly_detection' AND target_key IS NULL) OR "
            "(task <> 'anomaly_detection' AND target_key IS NOT NULL)",
            name="target_matches_task",
        ),
        CheckConstraint(
            f"task IN ({sql_values(TRAINED_MODEL_TASKS)})", name="task_known"
        ),
        CheckConstraint(
            f"serving_channel IN ({sql_values(SERVING_CHANNELS)})",
            name="serving_channel_known",
        ),
        CheckConstraint(
            "servable OR unservable_reason IS NOT NULL",
            name="unservable_has_reason",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(feature_keys) = 'array'",
                mysql="JSON_TYPE(feature_keys) = 'ARRAY'",
            ),
            name="feature_keys_are_an_array",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(serving_json) = 'object'",
                mysql="JSON_TYPE(serving_json) = 'OBJECT'",
            ),
            name="serving_is_an_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(signature_json) = 'object'",
                mysql="JSON_TYPE(signature_json) = 'OBJECT'",
            ),
            name="signature_is_an_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(metrics_json) = 'object'",
                mysql="JSON_TYPE(metrics_json) = 'OBJECT'",
            ),
            name="metrics_is_an_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(fingerprint_json) = 'object'",
                mysql="JSON_TYPE(fingerprint_json) = 'OBJECT'",
            ),
            name="fingerprint_is_an_object",
        ),
        Index(
            "ix_modeling_model_versions_archive_created",
            "archived_at",
            "created_at",
            "id",
        ),
    )
