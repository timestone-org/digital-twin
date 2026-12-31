"""Persist exact combination bindings alongside existing HVAC bindings."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "hvac_workflow_combos_20261201"
down_revision = "workflow_folder_lookup_20261201"
branch_labels = None
depends_on = None

_SCHEMA = "platform"
_TABLE = "hvac_workflow_combination_bindings"


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    op.create_table(
        _TABLE,
        sa.Column("model_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("scope_digest", sa.LargeBinary(32), nullable=False),
        sa.Column("running_set", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.Column("model_version_id", sa.Uuid(), nullable=False),
        sa.Column("updated_by", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint(
            "model_id", "kind", "scope_digest", name="pk_hvac_workflow_combos"
        ),
        sa.ForeignKeyConstraint(
            ["model_id"],
            ["platform.hvac_ac_models.id"],
            ondelete="CASCADE",
            name="fk_hvac_workflow_combos_model",
        ),
        sa.ForeignKeyConstraint(
            ["model_version_id"],
            ["platform.modeling_model_versions.id"],
            ondelete="RESTRICT",
            name="fk_hvac_workflow_combos_version",
        ),
        sa.CheckConstraint(
            "kind IN ('hvac_startup', 'hvac_shutdown')",
            name=op.f("ck_hvac_workflow_combos_kind"),
        ),
        sa.CheckConstraint(
            "cardinality(running_set) BETWEEN 2 AND 32",
            name=op.f("ck_hvac_workflow_combos_length"),
        ),
        schema=_SCHEMA,
    )
    op.create_index(
        "ix_hvac_workflow_combos_version",
        _TABLE,
        ["model_version_id"],
        schema=_SCHEMA,
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.drop_table(_TABLE, schema=_SCHEMA)
