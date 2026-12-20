"""抽取批次表：一次抽取跑出来的一整份开机事件数据。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.startups import BATCH_STATUSES, sql_values

_STATUS_VALUES = sql_values(BATCH_STATUSES)  # 合法抽取批次状态取值列表


class AcStartupBatch(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """记录房间开机事件的一次抽取批次及其进度与状态元数据。"""

    __tablename__ = "hvac_ac_startup_batches"

    room_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    params_fingerprint: Mapped[str] = mapped_column(Text, nullable=False)
    configuration_snapshot: Mapped[dict[str, object] | None] = mapped_column(
        JSONB, nullable=True
    )
    logic_version: Mapped[int] = mapped_column(Integer, nullable=False)
    window_start: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    window_end: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    status: Mapped[str] = mapped_column(Text, nullable=False)
    is_current: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    shard_total: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    shard_done: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    episode_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    unmatched_exclusion_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )

    __table_args__ = (
        CheckConstraint(f"status IN ({_STATUS_VALUES})", name="status_known"),
        CheckConstraint("window_start < window_end", name="window_ordered"),
        CheckConstraint(
            "shard_total >= 0 AND shard_done BETWEEN 0 AND shard_total",
            name="shards_within_total",
        ),
        CheckConstraint("episode_count >= 0", name="episode_count_nonnegative"),
        CheckConstraint(
            "status <> 'ready' OR shard_done = shard_total",
            name="ready_is_complete",
        ),
        CheckConstraint(
            "NOT is_current OR status = 'ready'", name="current_is_ready"
        ),
        CheckConstraint(
            "unmatched_exclusion_count >= 0",
            name="unmatched_exclusions_nonnegative",
        ),
        Index(
            "uq_hvac_ac_startup_batches_room_id_current",
            "room_id",
            unique=True,
            postgresql_where=text("is_current"),
        ),
        Index("ix_hvac_ac_startup_batches_room_id", "room_id"),
    )
