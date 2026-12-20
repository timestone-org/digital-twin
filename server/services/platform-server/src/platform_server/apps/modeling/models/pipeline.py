"""流水线表定义，保存分析图身份与图结构；code 创建后不可变更。

见 docs/MODELING_DESIGN.md §4.1。
"""

import uuid
from typing import Any

from sqlalchemy import CheckConstraint, ForeignKey, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from platform_server.apps.modeling.models.base import Base


class ModelingPipeline(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """一条流水线。`code` 全局唯一，导出导入按它对齐。"""

    __tablename__ = "modeling_pipelines"

    code: Mapped[str] = mapped_column(Text, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    folder_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(
            "platform.modeling_pipeline_folders.id",
            name="fk_modeling_pipelines_folder_id",
            ondelete="SET NULL",
        ),
        index=True,
    )
    graph_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    source_table_codes: Mapped[list[Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=list,
        server_default=text("'[]'::jsonb"),
    )
    created_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint("code"),
        CheckConstraint("length(code) BETWEEN 1 AND 64", name="code_sized"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            "jsonb_typeof(graph_json) = 'object'", name="graph_is_an_object"
        ),
        CheckConstraint(
            "jsonb_typeof(source_table_codes) = 'array'",
            name="source_table_codes_are_an_array",
        ),
    )
