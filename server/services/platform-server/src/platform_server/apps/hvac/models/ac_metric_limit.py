"""达标范围表：一台空调某个指标的上下限，后期判定是否达标的计算标准。"""

import uuid
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Numeric,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.hvac.datasets import limitable_metric_keys
from platform_server.apps.hvac.models.base import Base

LIMIT_PRECISION = 8  # 达标限值数值总精度
LIMIT_SCALE = 2  # 达标限值小数位数

_METRIC_VALUES = ", ".join(  # 可配置限值的指标取值列表
    f"'{key}'" for key in sorted(limitable_metric_keys())
)


class AcMetricLimit(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """记录空调单个指标的达标上下限范围，单侧为空表示该侧不限。"""

    __tablename__ = "hvac_ac_metric_limits"

    ac_unit_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_units.id"),
        nullable=False,
    )
    metric: Mapped[str] = mapped_column(portable_key_string(64), nullable=False)
    lower_limit: Mapped[Decimal | None] = mapped_column(
        Numeric(LIMIT_PRECISION, LIMIT_SCALE), nullable=True
    )
    upper_limit: Mapped[Decimal | None] = mapped_column(
        Numeric(LIMIT_PRECISION, LIMIT_SCALE), nullable=True
    )

    __table_args__ = (
        UniqueConstraint(
            "ac_unit_id",
            "metric",
            name="uq_hvac_ac_metric_limits_ac_unit_id_metric",
        ),
        CheckConstraint(f"metric IN ({_METRIC_VALUES})", name="metric_known"),
        CheckConstraint(
            "lower_limit IS NULL OR upper_limit IS NULL "
            "OR lower_limit <= upper_limit",
            name="bounds_ordered",
        ),
        CheckConstraint(
            "lower_limit IS NOT NULL OR upper_limit IS NOT NULL",
            name="bounds_not_both_null",
        ),
        Index("ix_hvac_ac_metric_limits_ac_unit_id", "ac_unit_id"),
    )
