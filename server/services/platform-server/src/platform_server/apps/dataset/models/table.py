"""定义台账定义数据模型，描述台账身份、采集周期与数据保留期。"""

from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, Integer, Text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    utc_datetime,
)
from platform_server.apps.dataset.models.base import Base
from platform_server.apps.dataset.protocols import COLLECT_MODES, sql_values

MIN_INTERVAL_MS = 1_000  # 最小采集桶宽（毫秒）
MAX_INTERVAL_MS = 86_400_000  # 最大采集桶宽（毫秒）


class DatasetTable(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """台账定义模型，维护台账唯一编码、名称、采集配置与启用状态。"""

    __tablename__ = "dataset_tables"

    code: Mapped[str] = mapped_column(
        portable_key_string(64), nullable=False, unique=True
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    collect_mode: Mapped[str] = mapped_column(Text, nullable=False)
    collect_interval_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    retention_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_collected_ts: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)

    __table_args__ = (
        CheckConstraint(
            f"collect_mode IN ({sql_values(COLLECT_MODES)})",
            name="collect_mode_known",
        ),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="length(code) BETWEEN 1 AND 64",
                mysql="char_length(code) BETWEEN 1 AND 64",
            ),
            name="code_sized",
        ),
        CheckConstraint(
            f"collect_interval_ms BETWEEN {MIN_INTERVAL_MS} "
            f"AND {MAX_INTERVAL_MS}",
            name="collect_interval_sane",
        ),
        CheckConstraint(
            "retention_days IS NULL OR retention_days > 0",
            name="retention_positive",
        ),
    )
