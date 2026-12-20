"""验证台账迁移定义与领域模型约束常量保持一致。"""

import importlib.util
from pathlib import Path
from types import ModuleType

from sqlalchemy import CheckConstraint

from platform_server.apps.dataset.models import (
    CODE_PATTERN,
    DEFAULT_CATEGORY,
    KEY_PATTERN,
    MAX_CATEGORY_LENGTH,
    MAX_DECIMALS,
    MAX_FORMULA_LENGTH,
    MAX_INTERVAL_MS,
    MIN_INTERVAL_MS,
    DatasetColumn,
    DatasetFormula,
)
from platform_server.apps.dataset.protocols import (
    AGG_FUNCS,
    COLLECT_MODES,
    COLUMN_SOURCES,
    COLUMN_TYPES,
    RECORD_SOURCES,
    sql_values,
)

# 迁移脚本目录
VERSIONS = Path(__file__).resolve().parents[2] / "migrations" / "versions"
PATTERN = "*add_dataset_tables.py"  # 台账建表迁移匹配模式
LIBRARY_PATTERN = "*add_dataset_formulas.py"  # 公式库迁移匹配模式


def _path_of(pattern: str) -> Path:
    """按通配模式定位唯一匹配的迁移文件。Args: pattern。"""
    matches = sorted(VERSIONS.glob(pattern))
    assert len(matches) == 1
    return matches[0]


def _migration_path() -> Path:
    """获取台账建表迁移文件路径。"""
    return _path_of(PATTERN)


def _load(pattern: str, name: str) -> ModuleType:
    """加载匹配的迁移文件为模块对象。Args: pattern, name。"""
    spec = importlib.util.spec_from_file_location(name, _path_of(pattern))
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _load_migration() -> ModuleType:
    """加载台账建表迁移模块。"""
    return _load(PATTERN, "dataset_ddl")


def _load_library_migration() -> ModuleType:
    """加载公式库建表迁移模块。"""
    return _load(LIBRARY_PATTERN, "dataset_library_ddl")


def test_the_migration_does_not_import_live_constants() -> None:
    """验证台账建表迁移不依赖服务端运行时常量。"""
    source = _migration_path().read_text(encoding="utf-8")
    assert "from platform_server" not in source
    assert "import platform_server" not in source


def test_the_five_closed_sets_match_the_live_literals() -> None:
    """验证五组枚举集合取值在迁移与领域定义间一致。"""
    module = _load_migration()
    assert sql_values(COLLECT_MODES) == module.COLLECT_MODES
    assert sql_values(COLUMN_SOURCES) == module.COLUMN_SOURCES
    assert sql_values(COLUMN_TYPES) == module.COLUMN_TYPES
    assert sql_values(AGG_FUNCS) == module.AGG_FUNCS
    assert sql_values(RECORD_SOURCES) == module.RECORD_SOURCES


def test_the_numeric_bounds_match_the_live_constants() -> None:
    """验证采集周期、公式长度与小数位上下界两侧一致。"""
    module = _load_migration()
    assert module.MIN_INTERVAL_MS == MIN_INTERVAL_MS
    assert module.MAX_INTERVAL_MS == MAX_INTERVAL_MS
    assert module.MAX_FORMULA_LENGTH == MAX_FORMULA_LENGTH
    assert module.MAX_DECIMALS == MAX_DECIMALS


def test_the_key_check_is_the_pydantic_pattern_with_doubled_quotes() -> None:
    """验证列键检查规则在校验模型与迁移约束间一致。"""
    module = _load_migration()
    assert (
        f"key ~ '{KEY_PATTERN.replace(chr(39), 2 * chr(39))}'"
        == module.KEY_CHECK
    )


def test_the_table_definition_carries_the_same_key_check_as_the_migration() -> (
    None
):
    """验证数据表元数据与迁移定义的列键检查约束一致。"""
    module = _load_migration()
    constraints = {
        constraint.name: str(constraint.sqltext)
        for constraint in DatasetColumn.__table__.constraints
        if isinstance(constraint, CheckConstraint)
    }
    assert (
        constraints["ck_dataset_columns_key_has_no_formula_token"]
        == module.KEY_CHECK
    )


def test_the_hypertable_parameters_are_the_ones_the_design_locked() -> None:
    """验证时序表分区与压缩参数符合约定。"""
    module = _load_migration()
    assert module.CHUNK_INTERVAL == "7 days"
    assert module.SEGMENT_BY == "table_id"
    assert module.ORDER_BY == "ts DESC"
    assert module.COMPRESS_AFTER == "30 days"


def test_the_hypertable_carries_no_retention_policy() -> None:
    """验证台账时序表未配置自动保留删除策略。"""
    source = _migration_path().read_text(encoding="utf-8")
    assert "add_retention_policy" not in source


def test_the_library_migration_does_not_import_live_constants() -> None:
    """验证公式库迁移不依赖服务端运行时常量。"""
    source = _path_of(LIBRARY_PATTERN).read_text(encoding="utf-8")
    assert "from platform_server" not in source
    assert "import platform_server" not in source


def test_the_library_bounds_match_the_live_constants() -> None:
    """验证公式体长度、分类长度与默认分类两侧一致。"""
    module = _load_library_migration()
    assert module.MAX_FORMULA_LENGTH == MAX_FORMULA_LENGTH
    assert module.MAX_CATEGORY_LENGTH == MAX_CATEGORY_LENGTH
    assert module.DEFAULT_CATEGORY == DEFAULT_CATEGORY


def test_the_code_check_is_the_column_key_rule_with_doubled_quotes() -> None:
    """验证公式编码约束与列键规则在迁移与模型间一致。"""
    module = _load_library_migration()
    assert CODE_PATTERN == KEY_PATTERN
    assert (
        f"code ~ '{CODE_PATTERN.replace(chr(39), 2 * chr(39))}'"
        == module.CODE_CHECK
    )


def test_the_library_table_carries_the_same_checks_as_the_migration() -> None:
    """验证公式库表元数据与迁移定义的编码约束一致。"""
    module = _load_library_migration()
    constraints = {
        constraint.name: str(constraint.sqltext)
        for constraint in DatasetFormula.__table__.constraints
        if isinstance(constraint, CheckConstraint)
    }
    assert (
        constraints["ck_dataset_formulas_code_has_no_formula_token"]
        == module.CODE_CHECK
    )


def test_the_library_migration_chains_onto_the_dataset_tables() -> None:
    """验证公式库迁移紧接台账建表迁移之后。"""
    assert _load_library_migration().down_revision == _load_migration().revision
