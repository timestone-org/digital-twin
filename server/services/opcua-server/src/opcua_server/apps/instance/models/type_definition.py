"""定义实例自定义类型表模型。"""

import uuid

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    json_object_default,
    portable_json,
    portable_key_string,
    portable_uuid,
)
from opcua_server.apps.instance.models.base import Base
from opcua_server.apps.instance.models.node import IDENTIFIER_KINDS

TYPE_KINDS = ("object_type", "variable_type", "data_type")  # 自定义类型种类
_IDENTIFIER_MAX = 256  # 类型标识唯一索引最大长度
_IDENTIFIER_KIND_MAX = 16  # 标识类型最大长度

# 自定义类型 SQL 字面量集合
_KIND_LITERALS = ", ".join(f"'{item}'" for item in TYPE_KINDS)
# 标识类型 SQL 字面量集合
_IDENTIFIER_LITERALS = ", ".join(f"'{item}'" for item in IDENTIFIER_KINDS)


class TypeDefinition(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示实例中的自定义类型定义。"""

    __tablename__ = "opcua_types"

    instance_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("opcua.opcua_instances.id", ondelete="CASCADE"),
        nullable=False,
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    browse_name: Mapped[str] = mapped_column(Text, nullable=False)
    identifier: Mapped[str] = mapped_column(
        portable_key_string(_IDENTIFIER_MAX), nullable=False
    )
    identifier_kind: Mapped[str] = mapped_column(
        portable_key_string(_IDENTIFIER_KIND_MAX),
        nullable=False,
        server_default=text("'string'"),
    )
    super_type_identifier: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    definition: Mapped[dict[str, object]] = mapped_column(
        portable_json(),
        nullable=False,
        default=dict,
        server_default=json_object_default(),
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "instance_id",
            "identifier",
            name="uq_opcua_types_instance_id_identifier",
        ),
        CheckConstraint("length(identifier) > 0", name="identifier_nonempty"),
        CheckConstraint("length(browse_name) > 0", name="browse_name_nonempty"),
        CheckConstraint(f"kind IN ({_KIND_LITERALS})", name="kind_valid"),
        CheckConstraint(
            f"identifier_kind IN ({_IDENTIFIER_LITERALS})",
            name="identifier_kind_valid",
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
        Index("ix_opcua_types_instance_id", "instance_id"),
    )
