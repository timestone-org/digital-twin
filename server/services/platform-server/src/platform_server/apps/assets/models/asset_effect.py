"""模型特效表：一个模型素材可挂载多份声明式特效包，正文在对象存储。"""

import uuid
from typing import Any

from sqlalchemy import BigInteger, CheckConstraint, Index, Integer, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin
from platform_server.apps.assets.models.base import Base


class AssetModelEffect(TimestampMixin, Base):
    """一个挂在三维模型素材下的特效文件记录。

    ⚠ 正文 JSON 字节落在对象存储 `models/{asset_id}/effects/{id}.json`，
    这里存校验后的身份、摘要与清单（变量/主题/图层/视点列表），列表与编辑器
    不需拉取整份特效 JSON 即可展示可绑变量。
    """

    __tablename__ = "asset_model_effects"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )
    schema_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default="1"
    )
    content_type: Mapped[str] = mapped_column(
        Text, nullable=False, server_default="application/json"
    )
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    checksum: Mapped[str] = mapped_column(Text, nullable=False)
    manifest_json: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default="{}"
    )
    created_by: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )

    __table_args__ = (
        CheckConstraint(
            "length(name) > 0", name="asset_model_effects_name_nonempty"
        ),
        CheckConstraint(
            "size_bytes > 0", name="asset_model_effects_size_positive"
        ),
        CheckConstraint(
            "schema_version >= 1", name="asset_model_effects_version_positive"
        ),
        Index("ix_asset_model_effects_asset_created", "asset_id", "created_at"),
    )
