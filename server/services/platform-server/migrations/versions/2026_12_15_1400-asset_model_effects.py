"""新增模型特效表，挂在三维模型素材下保存声明式特效包元信息与清单。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "asset_model_effects_20261215"
down_revision = "ac_observed_claim_20261213"
branch_labels = None
depends_on = None


def _effect_table_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    ts_now = sa.func.now()
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("asset_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "schema_version", sa.Integer(), server_default="1", nullable=False
        ),
        sa.Column(
            "content_type",
            sa.Text(),
            server_default="application/json",
            nullable=False,
        ),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("checksum", sa.Text(), nullable=False),
        sa.Column(
            "manifest_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("created_by", sa.Text(), server_default="", nullable=False),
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
        sa.PrimaryKeyConstraint("id", name="pk_asset_model_effects"),
        sa.CheckConstraint(
            "length(name) > 0", name="ck_asset_model_effects_name_nonempty"
        ),
        sa.CheckConstraint(
            "size_bytes > 0", name="ck_asset_model_effects_size_positive"
        ),
        sa.CheckConstraint(
            "schema_version >= 1",
            name="ck_asset_model_effects_version_positive",
        ),
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.create_table(
        "asset_model_effects",
        *_effect_table_columns(),
        schema="platform",
    )
    op.create_index(
        "ix_asset_model_effects_asset_created",
        "asset_model_effects",
        ["asset_id", "created_at"],
        schema="platform",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.drop_index(
        "ix_asset_model_effects_asset_created",
        table_name="asset_model_effects",
        schema="platform",
    )
    op.drop_table("asset_model_effects", schema="platform")
