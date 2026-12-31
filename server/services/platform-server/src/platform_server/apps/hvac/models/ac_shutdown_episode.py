"""关机事件表：一个房间从运行切换至全停并追踪至首次失标或终止的一次完整过程。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    Float,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_array,
    portable_json,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.shutdowns import (
    SHUTDOWN_OUTCOME_USABLE,
    SHUTDOWN_OUTCOMES,
)
from platform_server.apps.hvac.startups import PREDICTION_SOURCES, sql_values

_OUTCOME_VALUES = sql_values(SHUTDOWN_OUTCOMES)
_PREDICTION_SOURCE_VALUES = sql_values(PREDICTION_SOURCES)


class AcShutdownEpisode(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """一次全房关机事件事实及对应失标预测留存。"""

    __tablename__ = "hvac_ac_shutdown_episodes"

    batch_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_shutdown_batches.id", ondelete="CASCADE"),
        nullable=False,
    )
    room_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    # 全房全部空调停机的首帧时刻
    started_at: Mapped[datetime] = mapped_column(utc_datetime(), nullable=False)
    # 停机前一帧仍在运行的空调序号（升序）
    running_set: Mapped[list[str]] = mapped_column(
        portable_array(Text), nullable=False
    )
    # 连续全停后首次观测到越界的时刻
    lost_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    # 首次确认失标时长（分钟），0 表示全停首帧即失标
    loss_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # 全停期间最后确认达标的维持时长（分钟）
    hold_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    # 关机前一帧每台的原始读数：serial → 指标 → 值
    readings: Mapped[dict[str, dict[str, float | None]]] = mapped_column(
        portable_json(), nullable=False
    )
    # 关机前连续五分钟全房平均温湿度变化率（可选，用于 trend_5m 特征）
    temp_slope_5m: Mapped[float | None] = mapped_column(Float, nullable=True)
    humidity_slope_5m: Mapped[float | None] = mapped_column(
        Float, nullable=True
    )
    # 对应关机时刻生效模型的预测首次失标分钟数
    predicted_loss_minutes: Mapped[float | None] = mapped_column(
        Float, nullable=True
    )
    predicted_model_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    predicted_model_version_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    prediction_source: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "batch_id",
            "started_at",
            name="uq_hvac_ac_shutdown_episodes_batch_started",
        ),
        CheckConstraint(
            f"outcome IN ({_OUTCOME_VALUES})", name="outcome_known"
        ),
        CheckConstraint(
            DialectSql(
                postgresql="cardinality(running_set) > 0",
                mysql="JSON_LENGTH(running_set) > 0",
            ),
            name="running_set_nonempty",
        ),
        CheckConstraint(
            f"(outcome = '{SHUTDOWN_OUTCOME_USABLE}') = (lost_at IS NOT NULL)",
            name="loss_matches_outcome",
        ),
        CheckConstraint(
            "(lost_at IS NULL) = (loss_minutes IS NULL)",
            name="loss_min_matches_at",
        ),
        CheckConstraint(
            "loss_minutes IS NULL OR loss_minutes >= 0",
            name="loss_nonnegative",
        ),
        CheckConstraint(
            "hold_minutes IS NULL OR hold_minutes >= 0",
            name="hold_nonnegative",
        ),
        CheckConstraint(
            "(temp_slope_5m IS NULL) = (humidity_slope_5m IS NULL)",
            name="trend_pair",
        ),
        CheckConstraint(
            "predicted_loss_minutes IS NULL OR predicted_loss_minutes >= 0",
            name="predicted_nonneg",
        ),
        CheckConstraint(
            "prediction_source IS NULL "
            f"OR prediction_source IN ({_PREDICTION_SOURCE_VALUES})",
            name="pred_source_known",
        ),
        CheckConstraint(
            "(predicted_loss_minutes IS NULL) = (prediction_source IS NULL)",
            name="pred_pair",
        ),
        CheckConstraint(
            "predicted_loss_minutes IS NULL "
            "OR predicted_model_version_id IS NOT NULL",
            name="pred_version",
        ),
        Index("ix_hvac_ac_shutdown_episodes_room_id", "room_id"),
    )
