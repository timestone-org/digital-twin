"""定义模型特效元信息 ORM 模型。"""

import uuid
from typing import Any

from sqlalchemy import BigInteger, CheckConstraint, Index, Integer, Text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    TimestampMixin,
    json_object_default,
    portable_json,
    portable_uuid,
    text_default,
)
from platform_server.apps.assets.models.base import Base


class AssetModelEffect(TimestampMixin, Base):
    """挂在三维模型素材下的特效元信息记录。"""

    __tablename__ = "asset_model_effects"

    id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), primary_key=True)
    asset_id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("")
    )
    schema_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default="1"
    )
    content_type: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("application/json")
    )
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    checksum: Mapped[str] = mapped_column(Text, nullable=False)
    manifest_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, server_default=json_object_default()
    )
    created_by: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("")
    )

    __table_args__ = (
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint("size_bytes > 0", name="size_positive"),
        CheckConstraint("schema_version >= 1", name="version_positive"),
        Index("ix_asset_model_effects_asset_created", "asset_id", "created_at"),
    )
