"""验证运行态表名、列名与检查约束同共享口径一致。"""

from sqlalchemy import CheckConstraint

from collector_server.apps.collect.models.source_state import SourceState
from collectwire import (
    ERROR_CATEGORIES,
    STATE_COLUMNS,
    STATE_TABLE_NAME,
    STATES,
)


def _columns() -> tuple[str, ...]:
    """返回运行态模型映射的实际列名元组。"""
    return tuple(column.key for column in SourceState.__table__.columns)


def _check_sql() -> str:
    """拼接运行态表全部检查约束的 SQL 表达式。"""
    return " ".join(
        str(constraint.sqltext)
        for constraint in SourceState.__table__.constraints
        if isinstance(constraint, CheckConstraint)
    )


def test_the_table_name_is_the_shared_one() -> None:
    """验证运行态表名与共享契约常量一致。"""
    assert SourceState.__tablename__ == STATE_TABLE_NAME


def test_every_shared_column_exists_on_the_model() -> None:
    """验证模型包含共享口径声明的全部运行态列。"""
    assert set(STATE_COLUMNS) <= set(_columns())


def test_the_model_names_the_internal_columns() -> None:
    """验证模型除共享列外仅包含预期的内部列。"""
    assert set(_columns()) - set(STATE_COLUMNS) == {
        "created_at",
        "report_order",
    }


def test_the_state_check_constraint_lists_the_shared_states() -> None:
    """验证运行态检查约束覆盖全部共享状态取值。"""
    text = _check_sql()
    assert all(f"'{state}'" in text for state in STATES)


def test_the_category_check_constraint_lists_the_shared_categories() -> None:
    """验证错误分类检查约束覆盖全部共享分类取值。"""
    text = _check_sql()
    assert all(f"'{item}'" in text for item in ERROR_CATEGORIES)
