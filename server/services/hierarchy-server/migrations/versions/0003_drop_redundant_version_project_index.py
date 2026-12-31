"""移除被复合唯一约束覆盖的版本外键冗余索引。"""

import sqlalchemy as sa
from alembic import op

from lib.db import set_migration_timeouts

revision = "hierarchy_0003"  # 当前迁移版本标识
down_revision = "hierarchy_0002"  # 上游迁移版本标识
branch_labels = None  # 分支标签
depends_on = None  # 跨链依赖
SCHEMA = "hierarchy"  # 层级图数据库模式名
INDEX_NAME = "ix_hierarchy_versions_project_id"  # 待移除的冗余索引名
TABLE_NAME = "hierarchy_versions"  # 历史版本表名


def _physical_schema(bind: sa.Connection) -> str:
    """解析当前连接经命名空间映射后的物理模式名。Args: bind。"""
    translate_map = bind.get_execution_options().get("schema_translate_map")
    if isinstance(translate_map, dict):
        mapped = translate_map.get(SCHEMA)
        if isinstance(mapped, str):
            return mapped
    return SCHEMA


def _has_index(bind: sa.Connection) -> bool:
    """检查目标表上是否存在指定名称的索引。Args: bind。"""
    schema = _physical_schema(bind)
    indexes = sa.inspect(bind).get_indexes(TABLE_NAME, schema=schema)
    return any(index.get("name") == INDEX_NAME for index in indexes)


def upgrade() -> None:
    """移除已被复合唯一约束覆盖的单列项目标识索引。"""
    migration_context = op.get_context()
    if migration_context.dialect.name == "postgresql":
        op.execute("SET lock_timeout = '3s'")
        op.execute("SET statement_timeout = '60s'")
        with migration_context.autocommit_block():
            op.drop_index(
                INDEX_NAME,
                table_name=TABLE_NAME,
                schema=SCHEMA,
                if_exists=True,
                postgresql_concurrently=True,
            )
        return
    if migration_context.as_sql:
        op.drop_index(INDEX_NAME, table_name=TABLE_NAME, schema=SCHEMA)
        return
    bind = op.get_bind()
    set_migration_timeouts(bind, lock_timeout_s=3, statement_timeout_s=60)
    if _has_index(bind):
        op.drop_index(INDEX_NAME, table_name=TABLE_NAME, schema=SCHEMA)


def downgrade() -> None:
    """重建单列项目标识索引以支持回滚。"""
    migration_context = op.get_context()
    if migration_context.dialect.name == "postgresql":
        op.execute("SET lock_timeout = '3s'")
        op.execute("SET statement_timeout = '60s'")
        with migration_context.autocommit_block():
            op.drop_index(
                INDEX_NAME,
                table_name=TABLE_NAME,
                schema=SCHEMA,
                if_exists=True,
                postgresql_concurrently=True,
            )
            op.create_index(
                INDEX_NAME,
                TABLE_NAME,
                ["project_id"],
                schema=SCHEMA,
                postgresql_concurrently=True,
            )
        return
    if migration_context.as_sql:
        op.create_index(
            INDEX_NAME,
            TABLE_NAME,
            ["project_id"],
            schema=SCHEMA,
        )
        return
    bind = op.get_bind()
    set_migration_timeouts(bind, lock_timeout_s=3, statement_timeout_s=60)
    if not _has_index(bind):
        op.create_index(
            INDEX_NAME,
            TABLE_NAME,
            ["project_id"],
            schema=SCHEMA,
        )
