"""模型版本二进制产物的元数据模型。"""

import uuid
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKeyConstraint,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_uuid,
)
from platform_server.apps.modeling.models.base import Base, CreatedAtMixin


class ModelingModelArtifact(UuidPrimaryKeyMixin, CreatedAtMixin, Base):
    """模型版本对应的产物元数据，每个版本至多一条。"""

    __tablename__ = "modeling_model_artifacts"

    model_version_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    object_key: Mapped[str] = mapped_column(Text, nullable=False)
    digest: Mapped[str] = mapped_column(Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    format_version: Mapped[int] = mapped_column(Integer, nullable=False)
    runtime_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["model_version_id"],
            ["platform.modeling_model_versions.id"],
            name="fk_modeling_model_artifacts_version_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "model_version_id", name="uq_modeling_model_artifacts_version"
        ),
        CheckConstraint("length(object_key) > 0", name="object_key_nonempty"),
        CheckConstraint("length(digest) = 64", name="digest_is_sha256"),
        CheckConstraint("size_bytes > 0", name="size_positive"),
        CheckConstraint("format_version >= 1", name="format_version_valid"),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(runtime_json) = 'object'",
                mysql="JSON_TYPE(runtime_json) = 'OBJECT'",
            ),
            name="runtime_is_an_object",
        ),
    )
