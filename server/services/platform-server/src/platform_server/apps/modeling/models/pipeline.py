"""流水线表定义，保存分析图身份与图结构；code 创建后不可变更。

见 docs/MODELING_DESIGN.md §4.1。
"""

import uuid
from typing import Any

from sqlalchemy import CheckConstraint, ForeignKey, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    json_array_default,
    portable_json,
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.modeling.models.base import Base


class ModelingPipeline(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """一条流水线。`code` 全局唯一，导出导入按它对齐。"""

    __tablename__ = "modeling_pipelines"

    code: Mapped[str] = mapped_column(portable_key_string(64), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    folder_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey(
            "platform.modeling_pipeline_folders.id",
            name="fk_modeling_pipelines_folder_id",
            ondelete="SET NULL",
        ),
        index=True,
    )
    graph_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )
    source_table_codes: Mapped[list[Any]] = mapped_column(
        portable_json(),
        nullable=False,
        default=list,
        server_default=json_array_default(),
    )
    created_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint("code"),
        CheckConstraint(
            DialectSql(
                postgresql="length(code) BETWEEN 1 AND 64",
                mysql="char_length(code) BETWEEN 1 AND 64",
            ),
            name="code_sized",
        ),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(graph_json) = 'object'",
                mysql="JSON_TYPE(graph_json) = 'OBJECT'",
            ),
            name="graph_is_an_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(source_table_codes) = 'array'",
                mysql="JSON_TYPE(source_table_codes) = 'ARRAY'",
            ),
            name="source_table_codes_are_an_array",
        ),
    )
