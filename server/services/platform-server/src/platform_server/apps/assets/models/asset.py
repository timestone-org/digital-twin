"""定义素材元信息 ORM 模型。"""

import uuid

from sqlalchemy import BigInteger, CheckConstraint, Index, Text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql.elements import conv

from lib.db import (
    TimestampMixin,
    portable_key_string,
    portable_uuid,
    text_default,
)
from platform_server.apps.assets.kinds import ASSET_KINDS
from platform_server.apps.assets.models.base import Base

# 已登记素材类型的 SQL IN 列表
_KNOWN_KINDS = ", ".join(f"'{kind}'" for kind in ASSET_KINDS)
_KIND_MAX_LENGTH = 32  # 素材类型索引键最大长度


class Asset(TimestampMixin, Base):
    """素材元信息 ORM 模型。"""

    __tablename__ = "assets"

    id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), primary_key=True)
    kind: Mapped[str] = mapped_column(
        portable_key_string(_KIND_MAX_LENGTH), nullable=False
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    content_type: Mapped[str] = mapped_column(Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    checksum: Mapped[str] = mapped_column(Text, nullable=False)
    content_upload_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    content_revision: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    created_by: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("")
    )

    __table_args__ = (
        CheckConstraint(
            f"kind IN ({_KNOWN_KINDS})", name=conv("assets_kind_known")
        ),
        CheckConstraint("length(name) > 0", name=conv("assets_name_nonempty")),
        CheckConstraint("size_bytes > 0", name=conv("assets_size_positive")),
        Index("ix_assets_kind_created_at", "kind", "created_at"),
    )
