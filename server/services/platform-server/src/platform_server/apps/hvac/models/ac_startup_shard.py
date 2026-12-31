"""分片表：一次抽取里「房间 + 月」这一片跑到哪一步了。"""

import uuid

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
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.startups import SHARD_STATUSES, sql_values

_STATUS_VALUES = sql_values(SHARD_STATUSES)  # 合法分片状态取值列表
MAX_SHARD_ERROR_LENGTH = 500  # 分片错误信息最大长度


class AcStartupShard(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """记录抽取批次中单个房间月度分片的执行状态与原因。"""

    __tablename__ = "hvac_ac_startup_shards"

    batch_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_startup_batches.id", ondelete="CASCADE"),
        nullable=False,
    )
    month: Mapped[str] = mapped_column(portable_key_string(7), nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "batch_id",
            "month",
            name="uq_hvac_ac_startup_shards_batch_id_month",
        ),
        CheckConstraint(f"status IN ({_STATUS_VALUES})", name="status_known"),
        CheckConstraint(
            DialectSql(
                postgresql="month ~ '^[0-9]{4}-[0-9]{2}$'",
                mysql="REGEXP_LIKE(month, '^[0-9]{4}-[0-9]{2}$')",
            ),
            name="month_shaped",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"error IS NULL OR length(error) BETWEEN 1 AND "
                    f"{MAX_SHARD_ERROR_LENGTH}"
                ),
                mysql=(
                    f"error IS NULL OR char_length(error) BETWEEN 1 AND "
                    f"{MAX_SHARD_ERROR_LENGTH}"
                ),
            ),
            name="error_sized",
        ),
    )
