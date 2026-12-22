"""HVAC 任务的持久信封、投递租约与消费记录。"""

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, Index, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    UuidPrimaryKeyMixin,
    clock_default,
    portable_json,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.hvac.models.base import Base


class AcDispatch(UuidPrimaryKeyMixin, Base):
    """记录待投递与已消费的 HVAC 任务信封。"""

    __tablename__ = "hvac_dispatches"

    kind: Mapped[str] = mapped_column(Text, nullable=False)
    fields: Mapped[dict[str, str]] = mapped_column(
        portable_json(), nullable=False
    )
    dispatch_after: Mapped[datetime] = mapped_column(
        utc_datetime(),
        nullable=False,
        server_default=clock_default(),
    )
    dispatch_token: Mapped[uuid.UUID | None] = mapped_column(portable_uuid())
    published_at: Mapped[datetime | None] = mapped_column(utc_datetime())
    entry_id: Mapped[str | None] = mapped_column(Text)
    execution_token: Mapped[uuid.UUID | None] = mapped_column(portable_uuid())
    execution_until: Mapped[datetime | None] = mapped_column(utc_datetime())
    completed_at: Mapped[datetime | None] = mapped_column(utc_datetime())

    __table_args__ = (
        CheckConstraint(
            "kind IN ('training', 'shard', 'shutdown_shard')",
            name="kind_known",
        ),
        Index(
            "ix_hvac_dispatches_waiting",
            "dispatch_after",
            "id",
            postgresql_where=text("published_at IS NULL AND entry_id IS NULL"),
        ),
        Index(
            "ix_hvac_dispatches_completed",
            "completed_at",
            "id",
            postgresql_where=text("completed_at IS NOT NULL"),
        ),
    )
