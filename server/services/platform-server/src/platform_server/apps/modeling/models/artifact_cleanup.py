"""待清理建模产物的记录模型。"""

from datetime import datetime

from sqlalchemy import Index, Text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    utc_datetime,
    utc_now,
)
from platform_server.apps.modeling.models.base import Base


class ModelingArtifactCleanup(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """待清理的无引用建模产物记录。"""

    __tablename__ = "modeling_artifact_cleanup"
    __table_args__ = (
        Index(
            "ix_modeling_artifact_cleanup_available_at", "available_at", "id"
        ),
    )

    object_key: Mapped[str] = mapped_column(Text)
    available_at: Mapped[datetime] = mapped_column(
        utc_datetime(), server_default=utc_now()
    )
