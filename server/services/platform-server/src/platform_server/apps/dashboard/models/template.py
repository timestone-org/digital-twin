"""定义跨项目复用的整屏模板数据表模型。"""

import uuid
from typing import Any

from sqlalchemy import CheckConstraint, Index, Text
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.dashboard.models.base import EMPTY_JSON, Base

_CATEGORY_MAX_LENGTH = 64  # 模板分类索引键最大长度
_THUMBNAIL_TEXT = (  # 模板缩略图跨方言长文本列类型
    Text()
    .with_variant(mysql_dialect.MEDIUMTEXT(), "mysql")
    .with_variant(mysql_dialect.MEDIUMTEXT(), "mariadb")
)


class DashboardTemplate(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示可实例化到任意项目的整屏模板记录。"""

    __tablename__ = "dashboard_templates"

    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    category: Mapped[str | None] = mapped_column(
        portable_key_string(_CATEGORY_MAX_LENGTH), nullable=True
    )
    thumbnail: Mapped[str | None] = mapped_column(
        _THUMBNAIL_TEXT, nullable=True
    )
    payload_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, default=dict, server_default=EMPTY_JSON
    )
    source_project_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )

    __table_args__ = (
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            "category IS NULL OR length(category) > 0",
            name="category_nonempty",
        ),
        Index("ix_dashboard_templates_category", "category"),
    )
