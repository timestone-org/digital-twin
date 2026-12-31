"""验证公式库快照条目装配、参数序列化与调用探测契约。"""

from typing import Any

from platform_server.apps.dataset.formula import PARAM_COLUMN, PARAM_VALUE
from platform_server.apps.dataset.models import DatasetColumn, DatasetFormula
from platform_server.apps.dataset.services.formula_library import (
    entry_of,
    params_to_json,
    uses_library,
)


def row(**overrides: Any) -> DatasetFormula:
    """构造最小可用的库公式模型实例。

    Args: overrides。
    """
    values: dict[str, Any] = {
        "code": "占比",
        "name": "占比",
        "category": "basic",
        "expression": "{部分} / {整体} * 100",
        "params_json": [
            {"name": "部分", "kind": PARAM_COLUMN},
            {"name": "整体", "kind": PARAM_VALUE, "default": 1},
        ],
        "description": None,
        "is_builtin": False,
        "is_enabled": True,
    }
    values.update(overrides)
    return DatasetFormula(**values)


def column(**overrides: Any) -> DatasetColumn:
    """构造用于快照探测的台账列模型实例。

    Args: overrides。
    """
    values: dict[str, Any] = {"source": "formula", "formula": "{a} + 1"}
    values.update(overrides)
    return DatasetColumn(**values)


def test_a_row_becomes_the_entry_the_engine_expects() -> None:
    """验证库表记录正确转换为公式引擎条目。"""
    entry = entry_of(row())
    assert entry.signature() == "@占比(部分, 整体)"
    assert entry.params[1].kind == PARAM_VALUE
    assert entry.params[1].default == 1


def test_a_disabled_row_keeps_its_flag_in_the_snapshot() -> None:
    """验证已停用条目在快照中保留停用标记。"""
    assert entry_of(row(is_enabled=False)).is_enabled is False


def test_a_broken_parameter_is_skipped_rather_than_failing_the_load() -> None:
    """验证畸形形参项被跳过而不中断条目加载。"""
    entry = entry_of(
        row(params_json=[{"name": "部分"}, "坏掉的一项", {"kind": "column"}])
    )
    assert [param.name for param in entry.params] == ["部分"]


def test_a_parameter_without_a_kind_falls_back_to_column() -> None:
    """验证未指定种类的形参默认归类为列参数。"""
    entry = entry_of(row(params_json=[{"name": "部分"}]))
    assert entry.params[0].kind == PARAM_COLUMN


def test_the_stored_shape_round_trips() -> None:
    """验证形参对象序列化结果符合存储结构。"""
    assert params_to_json(entry_of(row()).params) == [
        {
            "name": "部分",
            "kind": PARAM_COLUMN,
            "label": "",
            "hint": "",
            "default": None,
        },
        {
            "name": "整体",
            "kind": PARAM_VALUE,
            "label": "",
            "hint": "",
            "default": 1,
        },
    ]


def test_a_table_without_any_call_skips_the_query() -> None:
    """验证不包含库公式调用的列集合返回假。"""
    assert uses_library([column(), column(formula="{b} * 2")]) is False


def test_one_call_anywhere_is_enough() -> None:
    """验证任意公式列包含库公式调用时返回真。"""
    assert uses_library([column(), column(formula="@占比({a}, 1)")]) is True


def test_the_draft_under_validation_counts_too() -> None:
    """验证额外待校验草稿包含库公式调用时返回真。"""
    assert uses_library([column()], extra="@占比({a}, 1)") is True


def test_a_stale_formula_on_a_manual_column_does_not_count() -> None:
    """验证人工录入列上的残留公式不触发公式库探测。"""
    stale = column(source="manual", formula="@占比({a}, 1)")
    assert uses_library([stale]) is False
