"""Validate workflow membership and index folder lookups online."""

from collections.abc import Sequence

from alembic import op

revision: str = "workflow_folder_lookup_20261201"
down_revision: str | None = "workflow_folder_schema_20261201"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SCHEMA = "platform"
_PIPELINES = "modeling_pipelines"
_INDEX = "ix_modeling_pipelines_folder_id"


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    with op.get_context().autocommit_block():
        _drop_index()
        op.create_index(
            _INDEX,
            _PIPELINES,
            ["folder_id"],
            schema=_SCHEMA,
            postgresql_concurrently=True,
        )
    op.execute(
        "ALTER TABLE platform.modeling_pipelines "
        "VALIDATE CONSTRAINT fk_modeling_pipelines_folder_id"
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    with op.get_context().autocommit_block():
        _drop_index()


def _drop_index() -> None:
    op.drop_index(
        _INDEX,
        table_name=_PIPELINES,
        schema=_SCHEMA,
        if_exists=True,
        postgresql_concurrently=True,
    )
