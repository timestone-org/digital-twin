"""定义三维特效插件、插件版本及模型特效引用关系表。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin
from platform_server.apps.assets.models.base import Base

PLUGIN_CATEGORIES = (  # 特效插件分类集合
    "fluid",
    "thermal",
    "mechanics",
    "environment",
    "indicator",
    "material",
    "composite",
    "custom",
)
PLUGIN_SOURCES = ("builtin", "uploaded")  # 特效插件来源集合
PLUGIN_RUNTIMES = ("declarative", "shader", "esm")  # 特效插件运行时集合
# 特效插件生命周期状态集合
PLUGIN_STATUSES = ("draft", "published", "deprecated", "disabled")

# 已知插件分类 SQL 字面量集合
_KNOWN_CATEGORIES = ", ".join(f"'{item}'" for item in PLUGIN_CATEGORIES)
# 已知插件来源 SQL 字面量集合
_KNOWN_SOURCES = ", ".join(f"'{item}'" for item in PLUGIN_SOURCES)
# 已知插件运行时 SQL 字面量集合
_KNOWN_RUNTIMES = ", ".join(f"'{item}'" for item in PLUGIN_RUNTIMES)
# 已知插件状态 SQL 字面量集合
_KNOWN_STATUSES = ", ".join(f"'{item}'" for item in PLUGIN_STATUSES)


class EffectPlugin(TimestampMixin, Base):
    """表示全局可复用的三维特效插件记录。"""

    __tablename__ = "effect_plugins"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    slug: Mapped[str] = mapped_column(Text, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )
    category: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(Text, nullable=False)
    runtime: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, server_default="draft"
    )
    latest_version: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )
    tags_json: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, server_default="[]"
    )
    thumbnail_path: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )
    created_by: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )

    __table_args__ = (
        UniqueConstraint("slug", name="uq_effect_plugins_slug"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            f"category IN ({_KNOWN_CATEGORIES})", name="category_valid"
        ),
        CheckConstraint(f"source IN ({_KNOWN_SOURCES})", name="source_valid"),
        CheckConstraint(
            f"runtime IN ({_KNOWN_RUNTIMES})", name="runtime_valid"
        ),
        CheckConstraint(f"status IN ({_KNOWN_STATUSES})", name="status_valid"),
        Index(
            "ix_effect_plugins_status_category",
            "status",
            "category",
            "updated_at",
        ),
    )


class EffectPluginVersion(TimestampMixin, Base):
    """表示特效插件的不可变版本记录。"""

    __tablename__ = "effect_plugin_versions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    plugin_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("effect_plugins.id", ondelete="CASCADE"),
        nullable=False,
    )
    version: Mapped[str] = mapped_column(Text, nullable=False)
    api_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default="1"
    )
    runtime: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, server_default="draft"
    )
    entry_file: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )
    package_size_bytes: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default="0"
    )
    checksum: Mapped[str] = mapped_column(Text, nullable=False)
    manifest_json: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default="{}"
    )
    files_json: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, server_default="[]"
    )
    release_notes: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )
    published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_by: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )

    __table_args__ = (
        UniqueConstraint(
            "plugin_id",
            "version",
            name="uq_effect_plugin_versions_plugin_version",
        ),
        CheckConstraint("api_version >= 1", name="api_positive"),
        CheckConstraint("package_size_bytes >= 0", name="size_nonneg"),
        CheckConstraint(
            f"runtime IN ({_KNOWN_RUNTIMES})", name="runtime_valid"
        ),
        CheckConstraint(f"status IN ({_KNOWN_STATUSES})", name="status_valid"),
        Index(
            "ix_effect_plugin_versions_plugin_id",
            "plugin_id",
            "created_at",
        ),
    )


class AssetModelEffectPlugin(Base):
    """表示模型特效方案与插件版本的引用关系。"""

    __tablename__ = "asset_model_effect_plugins"

    effect_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("asset_model_effects.id", ondelete="CASCADE"),
        primary_key=True,
    )
    plugin_version_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("effect_plugin_versions.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    __table_args__ = (
        Index("ix_asset_model_effect_plugins_pv", "plugin_version_id"),
    )
