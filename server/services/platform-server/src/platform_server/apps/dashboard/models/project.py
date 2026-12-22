"""定义大屏项目及其主题、品牌配置的数据表模型。"""

from typing import Any

from sqlalchemy import CheckConstraint, Text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
)
from platform_server.apps.dashboard.models.base import (
    EMPTY_JSON,
    EMPTY_JSON_ARRAY,
    Base,
)


class DashboardProject(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一组大屏所属的项目，承载项目级主题与品牌配置。"""

    __tablename__ = "dashboard_projects"

    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    theme_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, default=dict, server_default=EMPTY_JSON
    )
    brand_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, default=dict, server_default=EMPTY_JSON
    )
    custom_themes_json: Mapped[list[Any]] = mapped_column(
        portable_json(),
        nullable=False,
        default=list,
        server_default=EMPTY_JSON_ARRAY,
    )

    __table_args__ = (
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(custom_themes_json) = 'array'",
                mysql="JSON_TYPE(custom_themes_json) = 'ARRAY'",
            ),
            name="custom_themes_is_array",
        ),
    )
