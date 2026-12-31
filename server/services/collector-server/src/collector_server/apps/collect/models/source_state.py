"""定义数据源采集运行态 ORM 模型（ADR-0003）。"""

import uuid

from sqlalchemy import BigInteger, CheckConstraint, Integer, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from collector_server.apps.collect.models.base import Base
from collectwire import ERROR_CATEGORIES, STATE_TABLE_NAME, STATES
from lib.db import TimestampMixin, portable_key_string, portable_uuid

# 运行态枚举 SQL 字面量
_STATE_LITERALS = ", ".join(f"'{state}'" for state in STATES)
# 错误类别枚举 SQL 字面量
_CATEGORY_LITERALS = ", ".join(f"'{item}'" for item in ERROR_CATEGORIES)
_STATE_MAX = 32  # 运行态字段最大长度


class SourceState(TimestampMixin, Base):
    """表示单个数据源的当前采集运行态记录。"""

    __tablename__ = STATE_TABLE_NAME

    source_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), primary_key=True
    )
    state: Mapped[str] = mapped_column(
        portable_key_string(_STATE_MAX),
        nullable=False,
        server_default=text("'offline'"),
    )
    point_count: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0")
    )
    error_category: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    leader_instance: Mapped[str] = mapped_column(Text, nullable=False)
    report_order: Mapped[int | None] = mapped_column(BigInteger, nullable=True)

    __table_args__ = (
        CheckConstraint(f"state IN ({_STATE_LITERALS})", name="state_valid"),
        CheckConstraint(
            f"error_category IS NULL OR error_category IN "
            f"({_CATEGORY_LITERALS})",
            name="error_category_valid",
        ),
        CheckConstraint("point_count >= 0", name="point_count_not_negative"),
    )
