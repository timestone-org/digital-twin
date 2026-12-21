"""关机事件分片表：一次关机抽取里「房间 + 月」这一片跑到哪一步了。"""

import uuid

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.startups import SHARD_STATUSES, sql_values

_STATUS_VALUES = sql_values(SHARD_STATUSES)
MAX_SHUTDOWN_SHARD_ERROR_LENGTH = 500


class AcShutdownShard(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """一片关机抽取的进度，按 `(batch_id, month)` 唯一幂等落库。"""

    __tablename__ = "hvac_ac_shutdown_shards"

    batch_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("platform.hvac_ac_shutdown_batches.id", ondelete="CASCADE"),
        nullable=False,
    )
    month: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "batch_id",
            "month",
            name="uq_hvac_ac_shutdown_shards_batch_month",
        ),
        CheckConstraint(f"status IN ({_STATUS_VALUES})", name="status_known"),
        CheckConstraint("month ~ '^[0-9]{4}-[0-9]{2}$'", name="month_shaped"),
        CheckConstraint(
            f"error IS NULL OR length(error) BETWEEN 1 AND "
            f"{MAX_SHUTDOWN_SHARD_ERROR_LENGTH}",
            name="error_sized",
        ),
    )
