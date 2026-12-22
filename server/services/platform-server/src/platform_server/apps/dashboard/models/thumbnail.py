"""定义大屏缩略图的数据表模型。"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Text
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, portable_uuid
from platform_server.apps.dashboard.models.base import Base

MAX_THUMBNAIL_CHARS = 1_572_864  # 缩略图数据长度上限
_LONG_TEXT = (  # 支持大体积缩略图的跨方言长文本类型
    Text()
    .with_variant(mysql_dialect.MEDIUMTEXT(), "mysql")
    .with_variant(mysql_dialect.MEDIUMTEXT(), "mariadb")
)


class DashboardThumbnail(TimestampMixin, Base):
    """表示一张大屏对应的缩略图记录。"""

    __tablename__ = "dashboard_thumbnails"

    dashboard_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.dashboards.id", ondelete="CASCADE"),
        primary_key=True,
    )
    data: Mapped[str] = mapped_column(_LONG_TEXT, nullable=False)

    __table_args__ = (
        CheckConstraint(
            f"length(data) BETWEEN 1 AND {MAX_THUMBNAIL_CHARS}",
            name="data_len_in_range",
        ),
    )
