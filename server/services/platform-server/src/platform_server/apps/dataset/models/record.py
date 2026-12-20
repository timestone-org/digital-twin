"""定义台账记录数据模型，承载时间桶内的原始值、公式结果与人工修正。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin
from platform_server.apps.dataset.models.base import Base
from platform_server.apps.dataset.protocols import RECORD_SOURCES, sql_values


class DatasetRecord(TimestampMixin, Base):
    """台账单行记录模型，表示台账在指定时间桶下的取值与元信息。"""

    __tablename__ = "dataset_records"

    table_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True
    )
    ts: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), primary_key=True
    )
    row_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True
    )
    values_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    overrides_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    computed_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    compute_error: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    samples_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB, nullable=True
    )
    source: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint(
            f"source IN ({sql_values(RECORD_SOURCES)})", name="source_known"
        ),
    )
