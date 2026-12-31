"""验证公式分支、三值逻辑真值表、惰性求值与空值传播规则。"""

import pytest

from platform_server.apps.dataset.formula import (
    SCALAR_FUNCS,
    EvalContext,
    FormulaError,
    evaluate,
    parse_formula,
)
from platform_server.apps.dataset.formula.functions import LAZY_IMPL

LANDMINE = "{雷} - 1"  # 求值即报错的测试表达式
LANDMINE_VALUES = {"雷": "不是数"}  # 触发求值报错的测试字段值
UNKNOWN = "{未知}"  # 表示空值的测试表达式
# 至少需要两个参数的聚合函数名集合
_NEEDS_TWO_ARGS = frozenset(
    {"MIN", "MAX", "SUM", "AVG", "MEDIAN", "STDEV", "VAR", "VARP"}
)


def compute(source: str, **values: object) -> object:
    """按给定行值求值公式。Args: source, values。"""
    merged: dict[str, object] = {"未知": None, **LANDMINE_VALUES, **values}
    return evaluate(parse_formula(source), EvalContext(values=merged))


def test_the_landmine_really_does_explode() -> None:
    """验证触发错误表达式在被求值时确实抛出公式异常。"""
    with pytest.raises(FormulaError):
        compute(LANDMINE)


@pytest.mark.parametrize(
    ("left", "right", "expected"),
    [
        ("True", "True", True),
        ("True", "False", False),
        ("True", UNKNOWN, None),
        ("False", "True", False),
        ("False", "False", False),
        ("False", UNKNOWN, False),
        (UNKNOWN, "True", None),
        (UNKNOWN, "False", False),
        (UNKNOWN, UNKNOWN, None),
    ],
)
def test_the_conjunction_truth_table(
    left: str, right: str, expected: bool | None
) -> None:
    """验证与运算在函数与中缀形式下的三值真值表。

    Args: left, right, expected。
    """
    assert compute(f"AND({left}, {right})") is expected
    assert compute(f"{left} and {right}") is expected


@pytest.mark.parametrize(
    ("left", "right", "expected"),
    [
        ("True", "True", True),
        ("True", "False", True),
        ("True", UNKNOWN, True),
        ("False", "True", True),
        ("False", "False", False),
        ("False", UNKNOWN, None),
        (UNKNOWN, "True", True),
        (UNKNOWN, "False", None),
        (UNKNOWN, UNKNOWN, None),
    ],
)
def test_the_disjunction_truth_table(
    left: str, right: str, expected: bool | None
) -> None:
    """验证或运算在函数与中缀形式下的三值真值表。

    Args: left, right, expected。
    """
    assert compute(f"OR({left}, {right})") is expected
    assert compute(f"{left} or {right}") is expected


def test_the_truth_tables_extend_past_two_operands() -> None:
    """验证三值逻辑真值表适用于多于两个操作数的情形。"""
    assert compute(f"AND({UNKNOWN}, True, False)") is False
    assert compute(f"OR({UNKNOWN}, False, True)") is True


def test_a_conjunction_stops_at_the_first_falsehood() -> None:
    """验证与运算在遇到首个假值时短路返回。"""
    assert compute(f"AND(False, {LANDMINE} > 0)") is False


def test_a_disjunction_stops_at_the_first_truth() -> None:
    """验证或运算在遇到首个真值时短路返回。"""
    assert compute(f"OR(True, {LANDMINE} > 0)") is True


def test_an_unknown_does_not_stop_the_scan() -> None:
    """验证逻辑运算遇到未知值后继续求值后续操作数。"""
    with pytest.raises(FormulaError):
        compute(f"AND({UNKNOWN}, {LANDMINE} > 0)")
    with pytest.raises(FormulaError):
        compute(f"OR({UNKNOWN}, {LANDMINE} > 0)")


def test_the_canonical_blank_guard_returns_true_on_a_blank_column() -> None:
    """验证判空守卫表达式在列值为空时返回真。"""
    assert compute("OR(ISBLANK({x}), {x} == 0)", x=None) is True


def test_comparing_a_blank_column_to_zero_is_unknown_not_false() -> None:
    """验证空值与零比较返回未知而非假。"""
    assert compute("{x} == 0", x=None) is None


def test_a_branch_only_evaluates_the_arm_it_takes() -> None:
    """验证条件分支函数仅求值命中的分支。"""
    assert compute(f"IF(True, 1, {LANDMINE})") == 1
    assert compute(f"IF(False, {LANDMINE}, 2)") == 2


def test_a_multi_branch_only_evaluates_the_arm_it_takes() -> None:
    """验证多分支函数仅求值命中的分支。"""
    assert compute(f"IFS(True, 1, True, {LANDMINE}, {LANDMINE})") == 1


def test_a_ternary_only_evaluates_the_arm_it_takes() -> None:
    """验证三元表达式仅求值命中的分支。"""
    assert compute(f"1 if True else {LANDMINE}") == 1


def test_a_blank_condition_aborts_the_whole_branch_to_blank() -> None:
    """验证分支条件为空时整体结果返回空。"""
    assert compute(f"IF({UNKNOWN}, 1, 2)") is None
    assert compute(f"1 if {UNKNOWN} else 2") is None


def test_a_blank_condition_stops_a_multi_branch_dead() -> None:
    """验证多分支遇到空条件时直接中止并返回空。"""
    assert compute(f"IFS({UNKNOWN}, 1, True, 2, 3)") is None


def test_a_blank_check_placed_after_a_comparison_is_dead_code() -> None:
    """验证多分支中判空分支置于比较分支之后不会生效。"""
    assert (
        compute("IFS({x} == 0, '零', ISBLANK({x}), '缺数', '正常')", x=None)
        is None
    )
    assert (
        compute("IFS(ISBLANK({x}), '缺数', {x} == 0, '零', '正常')", x=None)
        == "缺数"
    )


def test_the_ternary_and_the_function_form_agree() -> None:
    """验证三元表达式与条件分支函数求值结果一致。"""
    assert compute("1 if {x} else 2", x=1) == compute("IF({x}, 1, 2)", x=1)
    assert compute("1 if {x} else 2", x=0) == compute("IF({x}, 1, 2)", x=0)


def test_negation_does_not_participate_in_the_three_valued_logic() -> None:
    """验证非运算对未知值返回空而不产生布尔值。"""
    assert compute(f"NOT({UNKNOWN})") is None
    assert compute(f"not {UNKNOWN}") is None
    assert compute("NOT(True)") is False


def test_a_branch_keeps_the_python_type_of_the_value_it_returns() -> None:
    """验证分支函数保留返回值的原始类型。"""
    assert compute("IF(True, '文本', 0)") == "文本"
    assert compute("IF(True, True, False)") is True


def test_the_arm_order_decides_which_value_wins() -> None:
    """验证多分支按条件顺序返回首个命中值。"""
    assert compute("IFS({x} > 1, '大', {x} > 0, '小', '零')", x=5) == "大"
    assert compute("IFS({x} > 1, '大', {x} > 0, '小', '零')", x=0.5) == "小"
    assert compute("IFS({x} > 1, '大', {x} > 0, '小', '零')", x=0) == "零"


def test_every_lazy_function_carries_a_laziness_proof() -> None:
    """验证惰性函数集合与已验证清单一致。"""
    assert set(LAZY_IMPL) == {"IF", "IFS", "AND", "OR"}


def _blank_call(name: str) -> str:
    """按参数下限构造全空实参的函数调用表达式。Args: name。"""
    low, _ = SCALAR_FUNCS[name]
    count = max(low, 2) if name in _NEEDS_TWO_ARGS else low
    return f"{name}({', '.join(['{未知}'] * count)})"


@pytest.mark.parametrize(
    "name", sorted(name for name in SCALAR_FUNCS if SCALAR_FUNCS[name][0] > 0)
)
def test_isblank_is_the_only_function_that_does_not_propagate_blank(
    name: str,
) -> None:
    """验证仅判空函数不向结果传播空值。Args: name。"""
    outcome = compute(_blank_call(name))
    if name == "ISBLANK":
        assert outcome is True
    else:
        assert outcome is None
