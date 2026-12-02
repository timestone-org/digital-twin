"""扩展模型版本文件夹与可空归类。"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "model_folder_schema_20261201"
down_revision: str | None = "modeling_promotion_20261130"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SCHEMA = "platform"
_FOLDERS = "modeling_version_folders"
_VERSIONS = ("modeling_model_versions", "modeling_rule_versions")


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.create_table(
        _FOLDERS,
        sa.Column("id", sa.Uuid(), nullable=False),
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
        sa.Column("name", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_modeling_version_folders")),
        sa.UniqueConstraint(
            "name", name=op.f("uq_modeling_version_folders_name")
        ),
        sa.CheckConstraint(
            "length(btrim(name)) > 0",
            name=op.f("ck_modeling_version_folders_name_nonempty"),
        ),
        schema=_SCHEMA,
    )
    for table in _VERSIONS:
        name = f"fk_{table}_folder_id"
        op.add_column(
            table,
            sa.Column("folder_id", sa.Uuid(), nullable=True),
            schema=_SCHEMA,
        )
        op.create_foreign_key(
            name,
            table,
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
    for table in reversed(_VERSIONS):
        op.drop_column(table, "folder_id", schema=_SCHEMA)
    op.drop_table(_FOLDERS, schema=_SCHEMA)
