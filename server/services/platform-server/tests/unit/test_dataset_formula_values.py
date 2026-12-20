"""验证公式值模型中空值、数值与布尔真假判断及一致性契约。

见 docs/DATASET_DESIGN.md §5.2。
"""

import math

import pytest

from platform_server.apps.dataset.formula import FormulaError
from platform_server.apps.dataset.formula.values import (
    finite_constant,
    is_blank,
    numbers_of,
    to_number,
    truthy,
)

OVERSIZED_NUMBER = int("9" * 401)  # 超出浮点表示范围的整数常量


@pytest.mark.parametrize("value", [None, "", "   ", "\t\n"])
def test_none_and_whitespace_only_text_are_blank(value: object) -> None:
    """验证 None 与纯空白字符串判为空值。

    Args: value。
    """
    assert is_blank(value) is True


@pytest.mark.parametrize("value", [0, 0.0, False, "0", "abc"])
def test_zero_and_false_are_not_blank(value: object) -> None:
    """验证零值、布尔假与非空文本不判为空值。

    Args: value。
    """
    assert is_blank(value) is False


def test_a_blank_reads_as_no_number() -> None:
    """验证空值解析为数值 None。"""
    assert to_number(None) is None
    assert to_number("  ") is None


def test_booleans_read_as_one_and_zero() -> None:
    """验证布尔真与假分别解析为 1.0 与 0.0。"""
    assert to_number(True) == 1.0
    assert to_number(False) == 0.0


def test_text_is_stripped_before_being_read_as_a_number() -> None:
    """验证数字文本解析前自动去除首尾空白。"""
    assert to_number(" 2.5 ") == 2.5


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_non_finite_numbers_read_as_blank_rather_than_erroring(
    value: float,
) -> None:
    """验证非有限浮点数解析为空值。

    Args: value。
    """
    assert to_number(value) is None


@pytest.mark.parametrize("value", ["nan", "inf", "-inf"])
def test_non_finite_text_reads_as_blank_too(value: str) -> None:
    """验证非有限数值文本解析为空值。

    Args: value。
    """
    assert to_number(value) is None


def test_unconvertible_text_is_an_error_in_an_arithmetic_slot() -> None:
    """验证无法转换为数字的文本抛出公式错误。"""
    with pytest.raises(FormulaError, match="非数字值"):
        to_number("停机")


def test_an_unsupported_type_is_an_error() -> None:
    """验证不支持的数据类型抛出公式错误。"""
    with pytest.raises(FormulaError, match="不支持的值类型"):
        to_number([1, 2])


def test_an_oversized_integer_is_a_formula_error_not_an_overflow() -> None:
    """验证超大整数数值转换抛出公式错误。"""
    with pytest.raises(FormulaError, match="超出可表示范围"):
        to_number(OVERSIZED_NUMBER)


def test_an_oversized_literal_is_rejected_at_the_boundary() -> None:
    """验证超大整数字面量在常量校验边界被拒绝。"""
    with pytest.raises(FormulaError, match="超出可表示范围"):
        finite_constant(OVERSIZED_NUMBER)


def test_an_infinite_literal_is_rejected_at_the_boundary() -> None:
    """验证无穷大常量在边界校验时被拒绝。"""
    with pytest.raises(FormulaError, match="超出可表示范围"):
        finite_constant(math.inf)


@pytest.mark.parametrize("value", [True, "文本", None, 3, 2.5])
def test_ordinary_literals_pass_through_untouched(value: object) -> None:
    """验证普通字面量原样通过常量校验。

    Args: value。
    """
    assert finite_constant(value) is value


def test_blank_reads_as_unknown_in_a_condition_slot() -> None:
    """验证空值在条件判断中返回未知 None。"""
    assert truthy(None) is None
    assert truthy("   ") is None


def test_zero_reads_as_false_and_any_other_number_as_true() -> None:
    """验证零值判假而其他非零数值判真。"""
    assert truthy(0) is False
    assert truthy(0.0) is False
    assert truthy(-1) is True


def test_the_string_zero_reads_as_false_because_text_goes_numeric_first() -> (
    None
):
    """验证数字字符串零在条件判断中判为假。"""
    assert truthy("0") is False


def test_unparseable_text_reads_as_true_and_never_raises() -> None:
    """验证无法解析为数值的非空文本判为真且不抛异常。"""
    assert truthy("停机") is True


@pytest.mark.parametrize("value", ["nan", "inf"])
def test_non_finite_text_reads_as_unknown_in_a_condition_slot(
    value: str,
) -> None:
    """验证非有限数值文本在条件判断中返回未知 None。

    Args: value。
    """
    assert truthy(value) is None


def test_booleans_read_as_themselves() -> None:
    """验证布尔值在条件判断中保持自身真假。"""
    assert truthy(True) is True
    assert truthy(False) is False


def test_a_non_scalar_value_falls_back_to_python_truthiness() -> None:
    """验证非标量值按常规布尔真值规则判断。"""
    assert truthy([1]) is True
    assert truthy([]) is False


def test_scalar_aggregation_skips_blanks_but_keeps_zero() -> None:
    """验证标量数值抽取跳过空值并保留零值。"""
    assert numbers_of([1, None, "  ", 0, "2"], "SUM") == [1.0, 0.0, 2.0]
