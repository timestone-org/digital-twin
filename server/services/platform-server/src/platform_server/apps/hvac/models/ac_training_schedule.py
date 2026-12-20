"""每个空调模型的定时训练规则及最近一次比较结果。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from platform_server.apps.hvac.models.base import Base


class AcTrainingSchedule(Base):
    """记录空调模型的定时训练调度规则与最近一次评估对比结果。"""

    __tablename__ = "hvac_ac_training_schedules"

    model_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        primary_key=True,
    )
    is_enabled: Mapped[bool] = mapped_column(Boolean)
    interval_minutes: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer)
    next_run_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True)
    )
    last_run_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True)
    )
    last_dispatch_id: Mapped[uuid.UUID | None] = mapped_column()
    last_status: Mapped[str | None] = mapped_column(Text)
    last_reason: Mapped[str | None] = mapped_column(Text)
    sample_count: Mapped[int | None] = mapped_column(Integer)
    incumbent_mae: Mapped[float | None] = mapped_column(Float)
    candidate_mae: Mapped[float | None] = mapped_column(Float)

    __table_args__ = (
        CheckConstraint(
            "interval_minutes BETWEEN 5 AND 525600", name="interval_valid"
        ),
        CheckConstraint("revision > 0", name="revision_positive"),
        CheckConstraint(
            "NOT is_enabled OR next_run_at IS NOT NULL", name="enabled_has_due"
        ),
        Index(
            "ix_hvac_ac_training_schedules_due",
            "next_run_at",
            "model_id",
            postgresql_where=text("is_enabled"),
        ),
    )
