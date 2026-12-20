"""验证历史表建表迁移字面量与时序领域常量保持一致。"""

import importlib.util
from pathlib import Path
from types import ModuleType

from timeseries import (
    CHUNK_INTERVAL,
    HISTORY_COLUMNS,
    HISTORY_TABLE,
    QUALITIES,
    SEGMENT_BY,
)

# 迁移脚本目录
VERSIONS = Path(__file__).resolve().parents[2] / "migrations" / "versions"


def _load_migration() -> ModuleType:
    """加载历史表建表迁移模块。"""
    matches = sorted(VERSIONS.glob("*add_point_history_hypertable.py"))
    assert len(matches) == 1
    spec = importlib.util.spec_from_file_location("history_ddl", matches[0])
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_migration_does_not_import_live_constants() -> None:
    """验证建表迁移不导入运行时领域常量。"""
    matches = sorted(VERSIONS.glob("*add_point_history_hypertable.py"))
    source = matches[0].read_text(encoding="utf-8")
    assert "from timeseries import" not in source
    assert "import timeseries" not in source


def test_quality_literals_match_the_domain_constant() -> None:
    """验证迁移质量位字面量与领域常量一致。"""
    module = _load_migration()
    literals: tuple[str, ...] = module.QUALITY_LITERALS
    assert literals == QUALITIES


def test_table_name_matches_the_domain_constant() -> None:
    """验证迁移表名与领域常量一致。"""
    module = _load_migration()
    assert module.TABLE == HISTORY_TABLE


def test_chunk_interval_matches_the_domain_constant() -> None:
    """验证迁移分块间隔与领域常量一致。"""
    module = _load_migration()
    hours = int(CHUNK_INTERVAL.total_seconds() // 3600)
    assert f"{hours} hours" == module.CHUNK_INTERVAL


def test_segment_by_matches_the_domain_constant() -> None:
    """验证迁移压缩段键与领域常量一致且包含点位编码。"""
    module = _load_migration()
    assert ", ".join(SEGMENT_BY) == module.SEGMENT_BY
    assert "point_code" in module.SEGMENT_BY


def test_every_declared_column_is_created() -> None:
    """验证迁移建表定义覆盖领域声明的全部列。"""
    matches = sorted(VERSIONS.glob("*add_point_history_hypertable.py"))
    source = matches[0].read_text(encoding="utf-8")
    for column in HISTORY_COLUMNS:
        assert f'"{column}"' in source or f"'{column}'" in source
