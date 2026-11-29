"""为确认删除增加持久的建模产物清理队列。"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "modeling_cleanup_20261129"
down_revision: str | None = "mineru_catalog_20261127"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "modeling_artifact_cleanup"
SCHEMA = "platform"
READY_INDEX = "ix_modeling_artifact_cleanup_available_at"


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.create_table(
        TABLE,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("object_key", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "available_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.PrimaryKeyConstraint("id", name="pk_modeling_artifact_cleanup"),
        schema=SCHEMA,
    )
    op.create_index(READY_INDEX, TABLE, ["available_at", "id"], schema=SCHEMA)


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.drop_table(TABLE, schema=SCHEMA)
