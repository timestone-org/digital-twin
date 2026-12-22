"""单机开机预测策略及同一采样时刻的两份预测。"""

import uuid
from datetime import datetime

from sqlalchemy import Float, ForeignKey, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import UuidPrimaryKeyMixin, portable_uuid, utc_datetime
from platform_server.apps.hvac.models.base import Base


class AcSelectionPolicy(UuidPrimaryKeyMixin, Base):
    """记录单机开机预测策略及其关联模型与环境阈值配置。"""

    __tablename__ = "hvac_selection_policies"

    is_enabled: Mapped[bool] = mapped_column(
        default=True, server_default=text("true")
    )
    model_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        unique=True,
    )
    balanced_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_models.id"),
    )
    recent_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_models.id"),
    )
    balanced_version: Mapped[uuid.UUID] = mapped_column(portable_uuid())
    recent_version: Mapped[uuid.UUID] = mapped_column(portable_uuid())
    balanced_trained_at: Mapped[datetime] = mapped_column(utc_datetime())
    recent_trained_at: Mapped[datetime] = mapped_column(utc_datetime())
    fingerprint: Mapped[str] = mapped_column(Text)
    serial: Mapped[str] = mapped_column(Text)
    min_temp: Mapped[float] = mapped_column(Float)
    max_temp: Mapped[float] = mapped_column(Float)
    humidity_limit: Mapped[float] = mapped_column(Float)


class AcSelectionForecast(Base):
    """记录策略在同一采样时刻对应的两份预测结果。"""

    __tablename__ = "hvac_selection_forecasts"

    policy_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_selection_policies.id", ondelete="CASCADE"),
        primary_key=True,
    )
    sampled_at: Mapped[datetime] = mapped_column(
        utc_datetime(), primary_key=True
    )
    recorded_at: Mapped[datetime] = mapped_column(utc_datetime())
    source: Mapped[str] = mapped_column(Text)
    balanced: Mapped[float] = mapped_column(Float)
    recent: Mapped[float] = mapped_column(Float)
