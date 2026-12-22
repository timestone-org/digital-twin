"""开机预测留存、房间生效模型时间线与历史预测补全任务表。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Float,
    ForeignKey,
    Index,
    Integer,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    DialectUniqueIndex,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_array,
    portable_json,
    portable_key_string,
    portable_uuid,
    utc_datetime,
    utc_now,
)
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUSES,
    PREDICTION_SOURCES,
    sql_values,
)

_PREDICTION_SOURCE_VALUES = sql_values(PREDICTION_SOURCES)
_BACKFILL_STATUS_VALUES = sql_values(BACKFILL_STATUSES)


class AcStartupPrediction(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """按自然键持久留存的开机预测记录，避免批次重算或清理后丢失当时预测。"""

    __tablename__ = "hvac_ac_startup_predictions"

    room_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    started_at: Mapped[datetime] = mapped_column(utc_datetime(), nullable=False)
    running_set: Mapped[list[str]] = mapped_column(
        portable_array(Text), nullable=False
    )
    predicted_duration_minutes: Mapped[float] = mapped_column(
        Float, nullable=False
    )
    predicted_model_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    predicted_model_version_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    prediction_source: Mapped[str] = mapped_column(Text, nullable=False)
    predicted_at: Mapped[datetime] = mapped_column(
        utc_datetime(), nullable=False
    )

    __table_args__ = (
        DialectUniqueIndex(
            "uq_hvac_ac_startup_predictions_key",
            "room_id",
            "started_at",
            "running_set",
            mysql_expressions=(
                "room_id",
                "started_at",
                "(CAST(SHA2(CAST(running_set AS CHAR(4096)), 256) "
                "AS CHAR(64)))",
            ),
        ),
        CheckConstraint(
            DialectSql(
                postgresql="cardinality(running_set) > 0",
                mysql="JSON_LENGTH(running_set) > 0",
            ),
            name="running_set_nonempty",
        ),
        CheckConstraint(
            "predicted_duration_minutes >= 0", name="pred_nonnegative"
        ),
        CheckConstraint(
            f"prediction_source IN ({_PREDICTION_SOURCE_VALUES})",
            name="source_known",
        ),
    )


class RoomStartupModelHistory(UuidPrimaryKeyMixin, Base):
    """房间当前生效开机模型及绑定映射的生效时间线（只追加）。"""

    __tablename__ = "hvac_room_model_history"

    room_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    effective_at: Mapped[datetime] = mapped_column(
        utc_datetime(), nullable=False
    )
    model_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    bindings_json: Mapped[list[dict[str, object]]] = mapped_column(
        portable_json(), nullable=False
    )
    updated_by: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(),
        nullable=False,
        server_default=utc_now(),
    )

    __table_args__ = (
        Index(
            "ix_hvac_room_model_history_room_effective",
            "room_id",
            "effective_at",
            "id",
        ),
    )


class AcStartupPredictionBackfill(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """房间历史开机事件的异步预测补全任务。"""

    __tablename__ = "hvac_startup_pred_backfills"

    room_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    batch_id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), nullable=False)
    status: Mapped[str] = mapped_column(
        portable_key_string(32),
        nullable=False,
        default=BACKFILL_STATUS_QUEUED,
        server_default=text(f"'{BACKFILL_STATUS_QUEUED}'"),
    )
    should_recompute_backfilled: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    total_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    processed_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    predicted_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    unavailable_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    skipped_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    requested_by: Mapped[str] = mapped_column(Text, nullable=False)
    traceparent: Mapped[str | None] = mapped_column(Text, nullable=True)
    lease_until: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )

    __table_args__ = (
        CheckConstraint(
            f"status IN ({_BACKFILL_STATUS_VALUES})", name="status_known"
        ),
        CheckConstraint(
            "total_count >= 0 AND processed_count >= 0 "
            "AND predicted_count >= 0 AND unavailable_count >= 0 "
            "AND skipped_count >= 0",
            name="counts_nonnegative",
        ),
        CheckConstraint(
            "status <> 'failed' OR error IS NOT NULL",
            name="failed_has_error",
        ),
        DialectUniqueIndex(
            "uq_hvac_startup_pred_backfills_room_active",
            "room_id",
            postgresql_where=text("status IN ('queued', 'running')"),
            mysql_expressions=(
                "(CASE WHEN status IN ('queued', 'running') "
                "THEN room_id ELSE NULL END)",
            ),
        ),
        Index(
            "ix_hvac_startup_pred_backfills_room_created",
            "room_id",
            "created_at",
        ),
        Index(
            "ix_hvac_startup_pred_backfills_pending",
            "status",
            "lease_until",
            "created_at",
            postgresql_where=text("status IN ('queued', 'running')"),
        ),
    )
