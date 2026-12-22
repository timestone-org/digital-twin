"""关机事件人工排除表：把某次关机标记为不可用于训练。"""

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
from platform_server.apps.hvac.models.ac_startup_exclusion import (
    MAX_EXCLUDED_BY_LENGTH,
    MAX_REASON_LENGTH,
)
from platform_server.apps.hvac.models.base import Base


class AcShutdownExclusion(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """一条关机人工排除，按自然键 `(room_id, started_at)` 跨批次留存。"""

    __tablename__ = "hvac_ac_shutdown_exclusions"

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
            name="uq_hvac_ac_shutdown_exclusions_room_started",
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
