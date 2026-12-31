"""模型版本与公式库条目之间的绑定关系表定义（§4.5、§7.4）。"""

import uuid
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKeyConstraint,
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
from platform_server.apps.modeling.models.base import Base


class ModelingBinding(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """一条绑定关系，每个公式库 code 至多绑定一个模型版本。"""

    __tablename__ = "modeling_bindings"

    fx_code: Mapped[str] = mapped_column(
        portable_key_string(64), nullable=False
    )
    model_version_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    param_map_json: Mapped[list[Any]] = mapped_column(
        portable_json(), nullable=False
    )
    param_names_snapshot: Mapped[list[Any]] = mapped_column(
        portable_json(), nullable=False
    )
    is_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    created_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["model_version_id"],
            ["platform.modeling_model_versions.id"],
            name="fk_modeling_bindings_model_version_id",
            ondelete="RESTRICT",
        ),
        UniqueConstraint("fx_code"),
        CheckConstraint(
            DialectSql(
                postgresql="length(fx_code) BETWEEN 1 AND 64",
                mysql="char_length(fx_code) BETWEEN 1 AND 64",
            ),
            name="fx_code_sized",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(param_map_json) = 'array'",
                mysql="JSON_TYPE(param_map_json) = 'ARRAY'",
            ),
            name="param_map_is_an_array",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(param_names_snapshot) = 'array'",
                mysql="JSON_TYPE(param_names_snapshot) = 'ARRAY'",
            ),
            name="param_names_snapshot_is_an_array",
        ),
    )
