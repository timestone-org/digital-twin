"""开机事件表：一个房间从全停到达标的一次完整过程。"""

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
from platform_server.apps.hvac.startups import (
    OUTCOME_USABLE,
    OUTCOMES,
    PREDICTION_SOURCES,
    sql_values,
)

_OUTCOME_VALUES = sql_values(OUTCOMES)  # 合法开机事件结果取值列表
_PREDICTION_SOURCE_VALUES = sql_values(PREDICTION_SOURCES)  # 预测来源取值列表


class AcStartupEpisode(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """记录房间从全停到达标的一次开机事件及起始读数事实。"""

    __tablename__ = "hvac_ac_startup_episodes"

    batch_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_startup_batches.id", ondelete="CASCADE"),
        nullable=False,
    )
    room_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    started_at: Mapped[datetime] = mapped_column(utc_datetime(), nullable=False)
    running_set: Mapped[list[str]] = mapped_column(
        portable_array(Text), nullable=False
    )
    complied_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    duration_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    readings: Mapped[dict[str, dict[str, float | None]]] = mapped_column(
        portable_json(), nullable=False
    )
    idle_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # 对应开机时刻生效模型的预测达标分钟数（历史事件可由当前模型补全）。
    # ⚠ NULL 表示无法预测或尚未补全，0.0 表示预测即时达标，绝不写 -1
    predicted_duration_minutes: Mapped[float | None] = mapped_column(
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
            name="uq_hvac_ac_startup_episodes_batch_id_started_at",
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
            f"(outcome = '{OUTCOME_USABLE}') = (complied_at IS NOT NULL)",
            name="compliance_matches_outcome",
        ),
        CheckConstraint(
            "(complied_at IS NULL) = (duration_minutes IS NULL)",
            name="duration_matches_compliance",
        ),
        CheckConstraint(
            "duration_minutes IS NULL OR duration_minutes >= 0",
            name="duration_nonnegative",
        ),
        CheckConstraint(
            "idle_minutes IS NULL OR idle_minutes >= 0",
            name="idle_nonnegative",
        ),
        CheckConstraint(
            "predicted_duration_minutes IS NULL "
            "OR predicted_duration_minutes >= 0",
            name="predicted_nonnegative",
        ),
        CheckConstraint(
            "prediction_source IS NULL "
            f"OR prediction_source IN ({_PREDICTION_SOURCE_VALUES})",
            name="pred_source_known",
        ),
        CheckConstraint(
            "(predicted_duration_minutes IS NULL) "
            "= (prediction_source IS NULL)",
            name="pred_pair",
        ),
        CheckConstraint(
            "predicted_duration_minutes IS NULL "
            "OR predicted_model_version_id IS NOT NULL",
            name="pred_version",
        ),
        Index("ix_hvac_ac_startup_episodes_room_id", "room_id"),
    )
