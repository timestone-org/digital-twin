"""开机事件表：一个房间从全停到达标的一次完整过程。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.startups import (
    OUTCOME_USABLE,
    OUTCOMES,
    sql_values,
)

_OUTCOME_VALUES = sql_values(OUTCOMES)  # 合法开机事件结果取值列表


class AcStartupEpisode(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """记录房间从全停到达标的一次开机事件及起始读数事实。"""

    __tablename__ = "hvac_ac_startup_episodes"

    batch_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("platform.hvac_ac_startup_batches.id", ondelete="CASCADE"),
        nullable=False,
    )
    room_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    running_set: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False)
    complied_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    duration_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    readings: Mapped[dict[str, dict[str, float | None]]] = mapped_column(
        JSONB, nullable=False
    )
    idle_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "batch_id",
            "started_at",
            name="uq_hvac_ac_startup_episodes_batch_id_started_at",
        ),
        CheckConstraint(
            f"outcome IN ({_OUTCOME_VALUES})", name="outcome_known"
        ),
        CheckConstraint(
            "cardinality(running_set) > 0", name="running_set_nonempty"
        ),
        CheckConstraint(
            f"(outcome = '{OUTCOME_USABLE}') = (complied_at IS NOT NULL)",
            name="compliance_matches_outcome",
        ),
        CheckConstraint(
            "(complied_at IS NULL) = (duration_minutes IS NULL)",
            name="duration_matches_compliance",
        ),
        CheckConstraint(
            "duration_minutes IS NULL OR duration_minutes >= 0",
            name="duration_nonnegative",
        ),
        CheckConstraint(
            "idle_minutes IS NULL OR idle_minutes >= 0",
            name="idle_nonnegative",
        ),
        Index("ix_hvac_ac_startup_episodes_room_id", "room_id"),
    )
