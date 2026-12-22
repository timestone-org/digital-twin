"""定义大屏画布节点树的数据表模型，详见 docs/DASHBOARD_DESIGN.md §1。"""

import uuid
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.dashboard.models.base import EMPTY_JSON, Base

MAX_CLIENT_KEY_LENGTH = 128  # 客户端节点键最大长度
MAX_MODULE_TYPE_LENGTH = 64  # 模块类型标识最大长度


class DashboardNode(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示大屏画布上的一个渲染节点及其几何位置与层级关系。"""

    __tablename__ = "dashboard_nodes"

    dashboard_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.dashboards.id", ondelete="CASCADE"),
        nullable=False,
    )
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    client_key: Mapped[str | None] = mapped_column(
        portable_key_string(MAX_CLIENT_KEY_LENGTH), nullable=True
    )
    module_type: Mapped[str] = mapped_column(Text, nullable=False)
    x_px: Mapped[int] = mapped_column("x", Integer, nullable=False)
    y_px: Mapped[int] = mapped_column("y", Integer, nullable=False)
    width_px: Mapped[int] = mapped_column("w", Integer, nullable=False)
    height_px: Mapped[int] = mapped_column("h", Integer, nullable=False)
    z_index: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    is_visible: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    config_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, default=dict, server_default=EMPTY_JSON
    )

    __table_args__ = (
        UniqueConstraint(
            "dashboard_id",
            "client_key",
            name="uq_dashboard_nodes_dashboard_id_client_key",
        ),
        UniqueConstraint(
            "id", "dashboard_id", name="uq_dashboard_nodes_id_dashboard_id"
        ),
        ForeignKeyConstraint(
            ["parent_id", "dashboard_id"],
            [
                "platform.dashboard_nodes.id",
                "platform.dashboard_nodes.dashboard_id",
            ],
            name="fk_dashboard_nodes_parent_id",
            ondelete="CASCADE",
        ),
        CheckConstraint("w > 0 AND h > 0", name="size_positive"),
        CheckConstraint(
            "parent_id IS NULL OR parent_id <> id", name="no_self_parent"
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"length(module_type) BETWEEN 1 AND "
                    f"{MAX_MODULE_TYPE_LENGTH}"
                ),
                mysql=(
                    f"char_length(module_type) BETWEEN 1 AND "
                    f"{MAX_MODULE_TYPE_LENGTH}"
                ),
            ),
            name="module_type_sized",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    "client_key IS NULL OR "
                    f"length(client_key) BETWEEN 1 AND {MAX_CLIENT_KEY_LENGTH}"
                ),
                mysql=(
                    "client_key IS NULL OR char_length(client_key) "
                    f"BETWEEN 1 AND {MAX_CLIENT_KEY_LENGTH}"
                ),
            ),
            name="client_key_sized",
        ),
        Index("ix_dashboard_nodes_dashboard_id", "dashboard_id"),
        Index("ix_dashboard_nodes_parent_id", "parent_id"),
    )
