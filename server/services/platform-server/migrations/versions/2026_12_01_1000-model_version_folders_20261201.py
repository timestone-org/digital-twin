"""验证文件夹外键并建立可续跑的版本查询索引。"""

from collections.abc import Sequence

from alembic import op

revision: str = "model_version_folders_20261201"
down_revision: str | None = "model_folder_schema_20261201"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VERSIONS = ("modeling_model_versions", "modeling_rule_versions")


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    with op.get_context().autocommit_block():
        for table in _VERSIONS:
            index = f"ix_{table}_folder_id"
            op.drop_index(
                index,
                table_name=table,
                schema="platform",
                if_exists=True,
                postgresql_concurrently=True,
            )
            op.create_index(
                index,
                table,
                ["folder_id"],
                schema="platform",
                postgresql_concurrently=True,
            )
    for table in _VERSIONS:
        op.execute(
            f"ALTER TABLE platform.{table} "
            f"VALIDATE CONSTRAINT fk_{table}_folder_id"
        )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    with op.get_context().autocommit_block():
        for table in _VERSIONS:
            op.drop_index(
                f"ix_{table}_folder_id",
                table_name=table,
                schema="platform",
                if_exists=True,
                postgresql_concurrently=True,
            )
