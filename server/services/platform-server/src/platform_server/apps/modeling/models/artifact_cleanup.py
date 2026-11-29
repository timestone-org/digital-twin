"""已经确认无业务引用的建模产物与下次认领时刻。"""

from datetime import datetime

from sqlalchemy import DateTime, Index, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from platform_server.apps.modeling.models.base import Base


class ModelingArtifactCleanup(UuidPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "modeling_artifact_cleanup"
    __table_args__ = (
        Index(
            "ix_modeling_artifact_cleanup_available_at", "available_at", "id"
        ),
    )

    object_key: Mapped[str] = mapped_column(Text)
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
