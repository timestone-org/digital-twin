"""定义采集点位 ORM 模型。"""

import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Float,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from collectwire import DATA_TYPES
from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.collect.models.base import Base
from platform_server.apps.collect.models.source import MIN_INTERVAL_MS
from platform_server.apps.collect.protocols import sql_values

_CODE_MAX_LENGTH = 64  # 点位编码唯一键最大长度


class CollectPoint(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """数据源下的采集点位表模型，以 (source_id, code) 唯一标识。"""

    __tablename__ = "collect_points"

    source_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    code: Mapped[str] = mapped_column(
        portable_key_string(_CODE_MAX_LENGTH), nullable=False
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    address: Mapped[str] = mapped_column(Text, nullable=False)
    data_type: Mapped[str] = mapped_column(Text, nullable=False)
    unit: Mapped[str | None] = mapped_column(Text, nullable=True)
    sampling_interval_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    deadband: Mapped[float] = mapped_column(Float, nullable=False)
    archive_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)
    archive_max_interval_ms: Mapped[int] = mapped_column(
        Integer, nullable=False
    )
    archive_retention_days: Mapped[int | None] = mapped_column(
        Integer, nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["source_id"],
            ["platform.collect_sources.id"],
            name="fk_collect_points_source_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint("source_id", "code"),
        Index("ix_collect_points_source_id", "source_id"),
        CheckConstraint(
            f"data_type IN ({sql_values(DATA_TYPES)})", name="data_type_known"
        ),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint("length(address) > 0", name="address_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="length(code) BETWEEN 1 AND 64",
                mysql="char_length(code) BETWEEN 1 AND 64",
            ),
            name="code_sized",
        ),
        CheckConstraint(
            f"sampling_interval_ms >= {MIN_INTERVAL_MS}",
            name="sampling_interval_sane",
        ),
        CheckConstraint("deadband >= 0", name="deadband_nonnegative"),
        CheckConstraint(
            "archive_max_interval_ms > 0", name="archive_interval_positive"
        ),
        CheckConstraint(
            "archive_retention_days IS NULL OR archive_retention_days > 0",
            name="retention_positive",
        ),
    )
