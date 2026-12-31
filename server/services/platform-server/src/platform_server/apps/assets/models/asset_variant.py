"""定义模型压缩档数据表及状态枚举。"""

import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Index,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql.elements import conv

from lib.db import (
    TimestampMixin,
    portable_key_string,
    portable_uuid,
    text_default,
)
from platform_server.apps.assets.models.base import Base
from platform_server.apps.assets.variants import MODEL_VARIANTS

VARIANT_STATUSES = ("pending", "ready", "failed")  # 压缩档生命周期状态
_VARIANT_MAX_LENGTH = 32  # 压缩档名称键最大长度
_STATUS_MAX_LENGTH = 16  # 压缩档状态最大长度

# 已知压缩档 SQL 字面量集合
_KNOWN_VARIANTS = ", ".join(f"'{name}'" for name in MODEL_VARIANTS)
# 已知压缩档状态 SQL 字面量集合
_KNOWN_STATUSES = ", ".join(f"'{name}'" for name in VARIANT_STATUSES)


class AssetModelVariant(TimestampMixin, Base):
    """表示单个模型素材的某一档压缩产物记录。"""

    __tablename__ = "asset_model_variants"

    id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), primary_key=True)
    asset_id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), nullable=False)
    variant: Mapped[str] = mapped_column(
        portable_key_string(_VARIANT_MAX_LENGTH), nullable=False
    )
    status: Mapped[str] = mapped_column(
        portable_key_string(_STATUS_MAX_LENGTH),
        nullable=False,
        server_default=text("'pending'"),
    )
    size_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    checksum: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("")
    )

    __table_args__ = (
        CheckConstraint(
            f"variant IN ({_KNOWN_VARIANTS})",
            name=conv("asset_model_variants_variant_known"),
        ),
        CheckConstraint(
            f"status IN ({_KNOWN_STATUSES})",
            name=conv("asset_model_variants_status_known"),
        ),
        CheckConstraint(
            "size_bytes IS NULL OR size_bytes > 0",
            name=conv("asset_model_variants_size_positive"),
        ),
        UniqueConstraint(
            "asset_id", "variant", name="uq_asset_model_variants_asset_variant"
        ),
        Index("ix_asset_model_variants_asset", "asset_id"),
    )
