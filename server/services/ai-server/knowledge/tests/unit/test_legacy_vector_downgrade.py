"""验证旧版向量表迁移回滚语句与初始表结构契约一致。"""

from __future__ import annotations

import importlib.util
import io
from pathlib import Path
from types import ModuleType

from alembic.migration import MigrationContext
from alembic.operations import Operations

# 迁移脚本目录
MIGRATIONS_DIR = Path(__file__).resolve().parents[2] / "migrations" / "versions"


def _load_migration(filename: str) -> ModuleType:
    """按文件名加载迁移脚本模块。

    Args: filename。
    """
    path = MIGRATIONS_DIR / filename
    spec = importlib.util.spec_from_file_location(path.stem, path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _compile_sql(callback: object) -> str:
    """将迁移回调编译为 SQL 文本。

    Args: callback。
    """
    buffer = io.StringIO()
    context = MigrationContext.configure(
        dialect_name="postgresql",
        opts={"as_sql": True, "output_buffer": buffer},
    )
    with Operations.context(context):
        assert callable(callback)
        callback()
    return buffer.getvalue()


def test_drop_legacy_vector_tables_downgrade_matches_original_schema() -> None:
    """验证回滚脚本恢复主键、向量列、约束与索引定义。"""
    module = _load_migration(
        "2026_09_03_1200-e5b7c2a91d46_drop_legacy_vector_tables.py"
    )
    sql = _compile_sql(module.downgrade)

    assert "id uuid NOT NULL" in sql
    assert "PRIMARY KEY (id)" in sql
    assert "embedding bytea NOT NULL" in sql
    assert "vector bytea" not in sql
    assert "CONSTRAINT dimensions_positive CHECK (dimensions > 0)" in sql
    assert (
        "CONSTRAINT vector_present CHECK (octet_length(embedding) > 0)" in sql
    )
    assert "CREATE UNIQUE INDEX IF NOT EXISTS uq_kb_chunk_vectors_chunk" in sql
    assert "CREATE INDEX IF NOT EXISTS ix_kb_chunk_vectors_base" in sql
