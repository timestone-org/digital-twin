"""新增三维特效插件主表、不可变版本表与模型特效引用关联表。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "effect_plugins_20261216"
down_revision = "asset_model_effects_20261215"
branch_labels = None
depends_on = None

_CATEGORIES = (
    "'fluid', 'thermal', 'mechanics', 'environment', "
    "'indicator', 'material', 'composite', 'custom'"
)
_SOURCES = "'builtin', 'uploaded'"
_RUNTIMES = "'declarative', 'shader', 'esm'"
_STATUSES = "'draft', 'published', 'deprecated', 'disabled'"


def _ts_columns() -> tuple[sa.Column[object], ...]:
    ts_now = sa.func.now()
    return (
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=ts_now,
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=ts_now,
            nullable=False,
        ),
    )


def _plugin_columns() -> tuple[sa.Column[object], ...]:
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("slug", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("category", sa.Text(), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("runtime", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="draft", nullable=False),
        sa.Column(
            "latest_version", sa.Text(), server_default="", nullable=False
        ),
        sa.Column(
            "tags_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "thumbnail_path", sa.Text(), server_default="", nullable=False
        ),
        sa.Column("created_by", sa.Text(), server_default="", nullable=False),
        *_ts_columns(),
    )


def _plugin_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_effect_plugins"),
        sa.UniqueConstraint("slug", name="uq_effect_plugins_slug"),
        sa.CheckConstraint(
            "length(name) > 0", name="ck_effect_plugins_name_nonempty"
        ),
        sa.CheckConstraint(
            f"category IN ({_CATEGORIES})",
            name="ck_effect_plugins_category_valid",
        ),
        sa.CheckConstraint(
            f"source IN ({_SOURCES})", name="ck_effect_plugins_source_valid"
        ),
        sa.CheckConstraint(
            f"runtime IN ({_RUNTIMES})", name="ck_effect_plugins_runtime_valid"
        ),
        sa.CheckConstraint(
            f"status IN ({_STATUSES})", name="ck_effect_plugins_status_valid"
        ),
    )


def _version_columns() -> tuple[sa.Column[object], ...]:
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("plugin_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("version", sa.Text(), nullable=False),
        sa.Column(
            "api_version", sa.Integer(), server_default="1", nullable=False
        ),
        sa.Column("runtime", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="draft", nullable=False),
        sa.Column("entry_file", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "package_size_bytes",
            sa.BigInteger(),
            server_default="0",
            nullable=False,
        ),
        sa.Column("checksum", sa.Text(), nullable=False),
        sa.Column(
            "manifest_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "files_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "release_notes", sa.Text(), server_default="", nullable=False
        ),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.Text(), server_default="", nullable=False),
        *_ts_columns(),
    )


def _version_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_effect_plugin_versions"),
        sa.ForeignKeyConstraint(
            ["plugin_id"],
            ["platform.effect_plugins.id"],
            name="fk_effect_plugin_versions_plugin_id",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "plugin_id",
            "version",
            name="uq_effect_plugin_versions_plugin_version",
        ),
        sa.CheckConstraint(
            "api_version >= 1", name="ck_effect_plugin_versions_api_positive"
        ),
        sa.CheckConstraint(
            "package_size_bytes >= 0",
            name="ck_effect_plugin_versions_size_nonneg",
        ),
        sa.CheckConstraint(
            f"runtime IN ({_RUNTIMES})",
            name="ck_effect_plugin_versions_runtime_valid",
        ),
        sa.CheckConstraint(
            f"status IN ({_STATUSES})",
            name="ck_effect_plugin_versions_status_valid",
        ),
    )


def _ref_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    return (
        sa.Column("effect_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "plugin_version_id", postgresql.UUID(as_uuid=True), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint(
            "effect_id",
            "plugin_version_id",
            name="pk_asset_model_effect_plugins",
        ),
        sa.ForeignKeyConstraint(
            ["effect_id"],
            ["platform.asset_model_effects.id"],
            name="fk_asset_model_effect_plugins_effect_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["plugin_version_id"],
            ["platform.effect_plugin_versions.id"],
            name="fk_asset_model_effect_plugins_plugin_version_id",
            ondelete="RESTRICT",
        ),
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    op.create_table(
        "effect_plugins",
        *_plugin_columns(),
        *_plugin_constraints(),
        schema="platform",
    )
    op.create_index(
        "ix_effect_plugins_status_category",
        "effect_plugins",
        ["status", "category", "updated_at"],
        schema="platform",
    )
    op.create_table(
        "effect_plugin_versions",
        *_version_columns(),
        *_version_constraints(),
        schema="platform",
    )
    op.create_index(
        "ix_effect_plugin_versions_plugin_id",
        "effect_plugin_versions",
        ["plugin_id", "created_at"],
        schema="platform",
    )
    op.create_table(
        "asset_model_effect_plugins", *_ref_columns(), schema="platform"
    )
    op.create_index(
        "ix_asset_model_effect_plugins_pv",
        "asset_model_effect_plugins",
        ["plugin_version_id"],
        schema="platform",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    op.drop_index(
        "ix_asset_model_effect_plugins_pv",
        table_name="asset_model_effect_plugins",
        schema="platform",
    )
    op.drop_table("asset_model_effect_plugins", schema="platform")
    op.drop_index(
        "ix_effect_plugin_versions_plugin_id",
        table_name="effect_plugin_versions",
        schema="platform",
    )
    op.drop_table("effect_plugin_versions", schema="platform")
    op.drop_index(
        "ix_effect_plugins_status_category",
        table_name="effect_plugins",
        schema="platform",
    )
    op.drop_table("effect_plugins", schema="platform")
