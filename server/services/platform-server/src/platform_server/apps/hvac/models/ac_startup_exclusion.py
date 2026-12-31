"""人工排除表：把某次开机标记为不可用于训练。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.hvac.models.base import Base

MAX_REASON_LENGTH = 500  # 排除原因最大长度
MAX_EXCLUDED_BY_LENGTH = 128  # 排除操作人标识最大长度


class AcStartupExclusion(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """记录按房间与起始时刻标识的人工排除开机事件记录。"""

    __tablename__ = "hvac_ac_startup_exclusions"

    room_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    started_at: Mapped[datetime] = mapped_column(utc_datetime(), nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    excluded_by: Mapped[str] = mapped_column(Text, nullable=False)

    __table_args__ = (
        UniqueConstraint(
            "room_id",
            "started_at",
            name="uq_hvac_ac_startup_exclusions_room_id_started_at",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=f"length(reason) BETWEEN 1 AND {MAX_REASON_LENGTH}",
                mysql=f"char_length(reason) BETWEEN 1 AND {MAX_REASON_LENGTH}",
            ),
            name="reason_sized",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"length(excluded_by) BETWEEN 1 AND "
                    f"{MAX_EXCLUDED_BY_LENGTH}"
                ),
                mysql=(
                    f"char_length(excluded_by) BETWEEN 1 AND "
                    f"{MAX_EXCLUDED_BY_LENGTH}"
                ),
            ),
            name="excluded_by_sized",
        ),
    )
