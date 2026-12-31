"""Add the workflow folder tree and nullable workflow membership."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "workflow_folder_schema_20261201"
down_revision: str | None = "hvac_workflow_bindings_20261201"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SCHEMA = "platform"
_FOLDERS = "modeling_pipeline_folders"
_PIPELINES = "modeling_pipelines"


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    _create_folders()
    _add_membership()


def _create_folders() -> None:
    op.create_table(
        _FOLDERS,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("parent_id", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name="pk_modeling_pipeline_folders"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 96",
            name=op.f("ck_modeling_pipeline_folders_name_length"),
        ),
        sa.UniqueConstraint(
            "parent_id",
            "name",
            name="uq_modeling_pipeline_folders_parent_id_name",
            postgresql_nulls_not_distinct=True,
        ),
        sa.ForeignKeyConstraint(
            ["parent_id"],
            ["platform.modeling_pipeline_folders.id"],
            name="fk_modeling_pipeline_folders_parent_id",
            ondelete="RESTRICT",
        ),
        schema=_SCHEMA,
    )


def _add_membership() -> None:
    op.add_column(
        _PIPELINES,
        sa.Column("folder_id", sa.Uuid(), nullable=True),
        schema=_SCHEMA,
    )
    op.create_foreign_key(
        "fk_modeling_pipelines_folder_id",
        _PIPELINES,
        _FOLDERS,
        ["folder_id"],
        ["id"],
        source_schema=_SCHEMA,
        referent_schema=_SCHEMA,
        ondelete="SET NULL",
        postgresql_not_valid=True,
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    op.drop_column(_PIPELINES, "folder_id", schema=_SCHEMA)
    op.drop_table(_FOLDERS, schema=_SCHEMA)
