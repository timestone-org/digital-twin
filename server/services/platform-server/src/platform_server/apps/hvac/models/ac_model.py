"""模型表：一个房间的达标时长预测器（配置 + 最近一次训练的产物）。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    Float,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_QUEUED,
    MODEL_STATUSES,
)
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.prediction_modes import PredictionMode
from platform_server.apps.hvac.startups import sql_values

_STATUS_VALUES = sql_values(MODEL_STATUSES)  # 合法模型状态取值列表


class AcModel(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """记录房间的达标时长预测模型配置、状态与训练评估信息。"""

    __tablename__ = "hvac_ac_models"
    configuration_snapshot: Mapped[dict[str, object] | None] = mapped_column(
        portable_json(), nullable=True
    )

    room_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(portable_key_string(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    prediction_mode: Mapped[PredictionMode | None] = mapped_column(
        Text, nullable=True
    )
    training_pipeline_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid()
    )
    workflow_run_id: Mapped[uuid.UUID | None] = mapped_column(portable_uuid())
    workflow_dispatch_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid()
    )
    serving_sets: Mapped[list[list[str]]] = mapped_column(
        portable_json(), nullable=False
    )
    half_life_days: Mapped[float] = mapped_column(Float, nullable=False)
    status: Mapped[str] = mapped_column(
        portable_key_string(32),
        nullable=False,
        default=MODEL_STATUS_QUEUED,
        server_default=text(f"'{MODEL_STATUS_QUEUED}'"),
    )
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    training_dispatch_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid()
    )
    feature_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    trained_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    batch_fingerprint: Mapped[str | None] = mapped_column(Text, nullable=True)
    precomputed_batch_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    batch_logic_version: Mapped[int | None] = mapped_column(
        Integer, nullable=True
    )
    window_start: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    window_end: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    sample_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    metrics: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    created_by: Mapped[str] = mapped_column(Text, nullable=False)

    __table_args__ = (
        UniqueConstraint(
            "room_id", "name", name="uq_hvac_ac_models_room_id_name"
        ),
        CheckConstraint(f"status IN ({_STATUS_VALUES})", name="status_known"),
        CheckConstraint(
            "prediction_mode IN ('startup', 'shutdown', 'both')",
            name="prediction_mode_known",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    "status <> 'not_requested' OR "
                    "(prediction_mode IS NOT DISTINCT FROM 'shutdown')"
                ),
                mysql=(
                    "status <> 'not_requested' OR "
                    "(prediction_mode <=> 'shutdown')"
                ),
            ),
            name="startup_training_mode",
        ),
        CheckConstraint("half_life_days > 0", name="half_life_positive"),
        CheckConstraint(
            "status <> 'failed' OR error IS NOT NULL", name="failed_has_error"
        ),
        CheckConstraint(
            "status <> 'ready' OR "
            "(trained_at IS NOT NULL AND "
            "(metrics IS NOT NULL OR workflow_run_id IS NOT NULL))",
            name="ready_is_trained",
        ),
        CheckConstraint(
            "sample_count IS NULL OR sample_count >= 0",
            name="sample_count_nonnegative",
        ),
        Index("ix_hvac_ac_models_status", "status"),
    )
