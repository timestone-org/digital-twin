"""共享工作流的文件夹层级。"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from platform_server.apps.modeling.models.base import Base, EagerDefaultsMixin


class ModelingPipelineFolder(
    UuidPrimaryKeyMixin, TimestampMixin, EagerDefaultsMixin, Base
):
    """工作流文件夹，空父级表示根目录。"""

    __tablename__ = "modeling_pipeline_folders"
    __table_args__ = (
        UniqueConstraint(
            "parent_id",
            "name",
            name="uq_modeling_pipeline_folders_parent_id_name",
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 96", name="name_length"
        ),
    )

    name: Mapped[str] = mapped_column(Text, nullable=False)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(
            "platform.modeling_pipeline_folders.id",
            name="fk_modeling_pipeline_folders_parent_id",
            ondelete="RESTRICT",
        )
    )
