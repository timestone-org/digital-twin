"""定义画布节点数据槽与数据来源的绑定表模型。"""

import uuid
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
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
from platform_server.apps.dashboard.models.base import Base
from platform_server.apps.dashboard.source_kinds import (
    SOURCE_KINDS,
    sql_values,
)

MAX_FIELD_KEY_LENGTH = 128  # 数据槽键最大长度
MAX_NODE_KEY_LENGTH = 256  # 点位标识最大长度

_SOURCE_KIND_VALUES = sql_values(SOURCE_KINDS)  # 允许的来源类型字面量列表


class DashboardBinding(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示画布节点数据槽与数据来源之间的一条绑定关系。"""

    __tablename__ = "dashboard_bindings"

    node_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.dashboard_nodes.id", ondelete="CASCADE"),
        nullable=False,
    )
    field_key: Mapped[str] = mapped_column(
        portable_key_string(MAX_FIELD_KEY_LENGTH), nullable=False
    )
    source_kind: Mapped[str] = mapped_column(Text, nullable=False)
    node_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    static_value_json: Mapped[Any | None] = mapped_column(
        portable_json(), nullable=True
    )
    compute_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    detail_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    transform_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )

    __table_args__ = (
        UniqueConstraint(
            "node_id",
            "field_key",
            name="uq_dashboard_bindings_node_id_field_key",
        ),
        CheckConstraint(
            f"source_kind IN ({_SOURCE_KIND_VALUES})", name="source_kind_known"
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"length(field_key) BETWEEN 1 AND {MAX_FIELD_KEY_LENGTH}"
                ),
                mysql=(
                    f"char_length(field_key) BETWEEN 1 AND "
                    f"{MAX_FIELD_KEY_LENGTH}"
                ),
            ),
            name="field_key_sized",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    "node_key IS NULL OR "
                    f"length(node_key) BETWEEN 1 AND {MAX_NODE_KEY_LENGTH}"
                ),
                mysql=(
                    "node_key IS NULL OR char_length(node_key) "
                    f"BETWEEN 1 AND {MAX_NODE_KEY_LENGTH}"
                ),
            ),
            name="node_key_sized",
        ),
        CheckConstraint(
            "source_kind <> 'opcua' OR node_key IS NOT NULL",
            name="opcua_has_node_key",
        ),
        Index("ix_dashboard_bindings_node_id", "node_id"),
    )
