"""定义实例地址空间节点表模型。"""

import uuid

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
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
    portable_array,
    portable_json,
    portable_key_string,
    portable_uuid,
)
from opcua_server.apps.instance.models.base import Base

NODE_CLASSES = ("object", "variable", "property", "method")  # 支持的节点类别
IDENTIFIER_KINDS = ("numeric", "string")  # 节点标识类型
DATA_TYPES = (  # 支持的节点数据类型
    "boolean",
    "sbyte",
    "byte",
    "int16",
    "uint16",
    "int32",
    "uint32",
    "int64",
    "uint64",
    "float",
    "double",
    "string",
    "datetime",
    "guid",
    "byte_string",
)

VALUE_RANK_MIN = -3  # 维度等级最小值
ACCESS_LEVEL_MIN = 0  # 访问级别最小值
ACCESS_LEVEL_MAX = 255  # 访问级别最大值
_IDENTIFIER_MAX = 256  # 节点标识唯一索引最大长度
_IDENTIFIER_KIND_MAX = 16  # 节点标识类型最大长度

# 节点类别 SQL 字面量集合
_CLASS_LITERALS = ", ".join(f"'{item}'" for item in NODE_CLASSES)
# 标识类型 SQL 字面量集合
_KIND_LITERALS = ", ".join(f"'{item}'" for item in IDENTIFIER_KINDS)
# 数据类型 SQL 字面量集合
_TYPE_LITERALS = ", ".join(f"'{item}'" for item in DATA_TYPES)


class Node(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示实例地址空间中的节点配置。"""

    __tablename__ = "opcua_nodes"

    instance_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("opcua.opcua_instances.id", ondelete="CASCADE"),
        nullable=False,
    )
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey("opcua.opcua_nodes.id", ondelete="CASCADE"),
        nullable=True,
    )
    browse_name: Mapped[str] = mapped_column(Text, nullable=False)
    node_class: Mapped[str] = mapped_column(Text, nullable=False)
    identifier: Mapped[str] = mapped_column(
        portable_key_string(_IDENTIFIER_MAX), nullable=False
    )
    identifier_kind: Mapped[str] = mapped_column(
        portable_key_string(_IDENTIFIER_KIND_MAX),
        nullable=False,
        server_default=text("'string'"),
    )
    data_type: Mapped[str | None] = mapped_column(Text, nullable=True)
    value_rank: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("-1")
    )
    array_dimensions: Mapped[list[int] | None] = mapped_column(
        portable_array(Integer), nullable=True
    )
    access_level: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )
    initial_value: Mapped[dict[str, object] | None] = mapped_column(
        portable_json(), nullable=True
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "instance_id",
            "identifier",
            name="uq_opcua_nodes_instance_id_identifier",
        ),
        CheckConstraint("length(identifier) > 0", name="identifier_nonempty"),
        CheckConstraint("length(browse_name) > 0", name="browse_name_nonempty"),
        CheckConstraint(
            f"node_class IN ({_CLASS_LITERALS})", name="node_class_valid"
        ),
        CheckConstraint(
            f"identifier_kind IN ({_KIND_LITERALS})",
            name="identifier_kind_valid",
        ),
        CheckConstraint(
            f"data_type IS NULL OR data_type IN ({_TYPE_LITERALS})",
            name="data_type_valid",
        ),
        CheckConstraint(
            f"value_rank >= {VALUE_RANK_MIN}", name="value_rank_in_range"
        ),
        CheckConstraint(
            f"access_level BETWEEN {ACCESS_LEVEL_MIN} AND {ACCESS_LEVEL_MAX}",
            name="access_level_in_range",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    "identifier_kind <> 'numeric' OR identifier ~ '^[0-9]+$'"
                ),
                mysql=(
                    "identifier_kind <> 'numeric' "
                    "OR REGEXP_LIKE(identifier, '^[0-9]+$')"
                ),
            ),
            name="numeric_identifier_is_digits",
        ),
        CheckConstraint(
            "parent_id IS NULL OR parent_id <> id", name="no_self_parent"
        ),
        Index("ix_opcua_nodes_instance_id", "instance_id"),
        Index("ix_opcua_nodes_parent_id", "parent_id"),
    )
