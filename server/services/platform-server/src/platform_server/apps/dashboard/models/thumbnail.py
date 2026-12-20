"""定义大屏缩略图的数据表模型。"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin
from platform_server.apps.dashboard.models.base import Base

MAX_THUMBNAIL_CHARS = 1_572_864  # 缩略图数据长度上限


class DashboardThumbnail(TimestampMixin, Base):
    """表示一张大屏对应的缩略图记录。"""

    __tablename__ = "dashboard_thumbnails"

    dashboard_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("platform.dashboards.id", ondelete="CASCADE"),
        primary_key=True,
    )
    data: Mapped[str] = mapped_column(Text, nullable=False)

    __table_args__ = (
        CheckConstraint(
            f"length(data) BETWEEN 1 AND {MAX_THUMBNAIL_CHARS}",
            name="data_len_in_range",
        ),
    )
