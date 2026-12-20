"""定义点位历史宽表 ORM 模型（ADR-0003、COLLECT_DESIGN.md §6）。"""

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, Double, Text, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from collector_server.apps.collect.models.base import Base
from timeseries import HISTORY_TABLE, QUALITIES

# 质量枚举 SQL 字面量
_QUALITY_LITERALS = ", ".join(f"'{quality}'" for quality in QUALITIES)


class PointHistory(Base):
    """表示单个点位在某一时刻的历史读数记录。"""

    __tablename__ = HISTORY_TABLE

    source_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True
    )
    point_code: Mapped[str] = mapped_column(Text, primary_key=True)
    ts: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), primary_key=True
    )
    value_num: Mapped[float | None] = mapped_column(Double, nullable=True)
    value_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    quality: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'good'")
    )

    __table_args__ = (
        CheckConstraint(f"quality IN ({_QUALITY_LITERALS})", name="quality"),
    )
