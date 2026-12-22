"""折外预测表：每条可用事件「模型没见过它」的那次预测与实际的对比。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    Float,
    ForeignKey,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    UuidPrimaryKeyMixin,
    portable_array,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.hvac.models.base import Base


class AcModelPrediction(UuidPrimaryKeyMixin, Base):
    """记录单个模型对可用事件的折外预测分位值与实际时长对比。"""

    __tablename__ = "hvac_ac_model_predictions"

    model_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        nullable=False,
    )
    started_at: Mapped[datetime] = mapped_column(utc_datetime(), nullable=False)
    running_set: Mapped[list[str]] = mapped_column(
        portable_array(Text), nullable=False
    )
    actual_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    p10: Mapped[float] = mapped_column(Float, nullable=False)
    p50: Mapped[float] = mapped_column(Float, nullable=False)
    p90: Mapped[float] = mapped_column(Float, nullable=False)
    fold: Mapped[int] = mapped_column(Integer, nullable=False)

    __table_args__ = (
        UniqueConstraint(
            "model_id",
            "started_at",
            name="uq_hvac_ac_model_predictions_model_id_started_at",
        ),
        CheckConstraint(
            "p10 >= 0 AND p10 <= p50 AND p50 <= p90",
            name="quantiles_ordered",
        ),
        CheckConstraint("actual_minutes >= 0", name="actual_nonnegative"),
        CheckConstraint("fold >= 0", name="fold_nonnegative"),
    )
