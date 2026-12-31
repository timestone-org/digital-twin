"""报告十进制公式求值器的全量运算符、标量函数、三值逻辑与边界契约。"""

from decimal import Decimal

import pytest

from platform_server.apps.dataset.formula import SCALAR_FUNCS
from platform_server.apps.dataset.formula.functions import SCALAR_IMPL
from platform_server.apps.dataset.services.report_formula import (
    _LAZY_HANDLERS,
    FormulaError,
    evaluate_metrics,
)
from platform_server.apps.dataset.services.report_formula_math import (
    DECIMAL_SCALAR_FUNCS,
    decimal_context,
    finite_decimal_constant,
    to_decimal,
    truthy,
)

OVERSIZED_INTEGER = int("9" * 401)  # 超出十进制范围的整数样例


def test_decimal_evaluator_covers_all_registered_scalar_functions() -> None:
    """验证求值器覆盖全部已注册的标量函数。"""
    covered = set(_LAZY_HANDLERS) | set(DECIMAL_SCALAR_FUNCS) | set(SCALAR_IMPL)
    assert set(SCALAR_FUNCS) <= covered


@pytest.mark.parametrize(
    ("expression", "values", "expected"),
    [
        ("0.1 + 0.2", {}, Decimal("0.3")),
        ("0.3 - 0.1", {}, Decimal("0.2")),
        ("0.1 * 3", {}, Decimal("0.3")),
        ("10 / 4", {}, Decimal("2.5")),
        ("-1 // 3", {}, Decimal("-1")),
        ("1 // -3", {}, Decimal("-1")),
        ("-6 // 3", {}, Decimal("-2")),
        ("-1 % 3", {}, Decimal("2")),
        ("1 % -3", {}, Decimal("-2")),
        ("0.7 % 0.3", {}, Decimal("0.1")),
        ("0.1 ** 2", {}, Decimal("0.01")),
        ("(-3) ** 2", {}, Decimal("9")),
        ("4 ** 0.5", {}, Decimal("2")),
        ("0 ** 0", {}, Decimal("1")),
        ("0 ** 2", {}, Decimal("0")),
        ("+{value}", {"value": Decimal("2.5")}, Decimal("2.5")),
        ("-{value}", {"value": Decimal("2.5")}, Decimal("-2.5")),
        ("-{value}", {"value": Decimal("0.0")}, Decimal("0")),
        ("+{value}", {"value": None}, None),
        ("-{value}", {"value": None}, None),
        ("{left} + {right}", {"left": None, "right": Decimal("1")}, None),
    ],
)
def test_decimal_arithmetic_operators_keep_exact_semantics(
    expression: str, values: dict[str, object], expected: object
) -> None:
    """验证十进制算术运算符保持精确语义与空值传播。

    Args: expression, values, expected。
    """
    assert evaluate_metrics(expression, values) == expected


@pytest.mark.parametrize(
    ("expression", "values"),
    [
        ("1 / 0", {}),
        ("1 // 0", {}),
        ("1 % 0", {}),
        ("MOD(1, 0)", {}),
        ("0 ** -1", {}),
        ("(-4) ** 0.5", {}),
        ("10 ** 400", {}),
        ("1e308 * 10", {}),
        ("1e308 // 1e-100", {}),
        ("SQRT(-1)", {}),
        ("LN(0)", {}),
        ("LN(-2)", {}),
        ("LOG10(0)", {}),
        ("LOG2(0)", {}),
        ("LOG(0)", {}),
        ("LOG(8, 0)", {}),
        ("LOG(8, 1)", {}),
        ("LOG(8, -2)", {}),
        ("LOG(8, {base})", {"base": None}),
        ("EXP(100000)", {}),
        ("ASIN(2)", {}),
        ("ROUND({big}, -309)", {"big": Decimal("6e308")}),
        ("SUM({big}, {big})", {"big": Decimal("6e308")}),
        ("AVG({big}, {big})", {"big": Decimal("6e308")}),
        ("MEDIAN({big}, {big})", {"big": Decimal("6e308")}),
        ("VAR(1e200, -1e200)", {}),
        ("VAR({big}, {big})", {"big": Decimal("6e308")}),
        ("VARP(1e200, -1e200)", {}),
        ("STDEV(1e200, -1e200)", {}),
        ("HYPOT({big}, {big})", {"big": Decimal("8e308")}),
        ("SIN({big})", {"big": Decimal("6e308")}),
    ],
)
def test_out_of_domain_and_overflow_expressions_yield_none(
    expression: str, values: dict[str, object]
) -> None:
    """验证越界或溢出表达式返回空值。

    Args: expression, values。
    """
    assert evaluate_metrics(expression, values) is None


@pytest.mark.parametrize(
    ("expression", "values", "expected"),
    [
        ("ABS(-3.5)", {}, Decimal("3.5")),
        ("ABS(-0.0)", {}, Decimal("0")),
        ("CEIL(1.2)", {}, Decimal("2")),
        ("FLOOR(1.8)", {}, Decimal("1")),
        ("TRUNC(-2.7)", {}, Decimal("-2")),
        ("SIGN(-5)", {}, Decimal("-1")),
        ("SIGN(0)", {}, Decimal("0")),
        ("SIGN(5)", {}, Decimal("1")),
        ("MOD(-1, 3)", {}, Decimal("2")),
        ("CLAMP(120, 0, 100)", {}, Decimal("100")),
        ("CLAMP({value}, 0, 100)", {"value": None}, None),
        ("SQRT(9)", {}, Decimal("3")),
        ("SQRT(0.04)", {}, Decimal("0.2")),
        ("SQRT({value})", {"value": None}, None),
        ("POW(2, 10)", {}, Decimal("1024")),
        ("POW({left}, 2)", {"left": None}, None),
        ("HYPOT(3, 4)", {}, Decimal("5")),
        ("HYPOT(0, 0)", {}, Decimal("0")),
        ("LN(1)", {}, Decimal("0")),
        ("LOG10(1000)", {}, Decimal("3")),
        ("LOG2(8)", {}, Decimal("3")),
        ("LOG(1)", {}, Decimal("0")),
        ("LOG(8, 2)", {}, Decimal("3")),
        ("EXP(0)", {}, Decimal("1")),
        ("ROUND(2.675, 2)", {}, Decimal("2.68")),
        ("ROUND(-2.5, 0)", {}, Decimal("-3")),
        ("ROUND(1.6)", {}, Decimal("2")),
        ("ROUND(1.6, {places})", {"places": None}, None),
        ("ROUND({value}, 2)", {"value": None}, None),
        ("ROUND(1.25, 1e30)", {}, Decimal("1.25")),
        ("ROUND(1.25, -1e30)", {}, Decimal("0")),
        ("ROUND(0, 2)", {}, Decimal("0")),
    ],
)
def test_decimal_math_functions_preserve_precision(
    expression: str, values: dict[str, object], expected: object
) -> None:
    """验证十进制数学函数保持预期精度与空值语义。

    Args: expression, values, expected。
    """
    assert evaluate_metrics(expression, values) == expected


@pytest.mark.parametrize(
    ("expression", "values", "expected"),
    [
        (
            "MIN({first}, {second}, {third})",
            {"first": Decimal("1"), "second": None, "third": Decimal("3")},
            Decimal("1"),
        ),
        (
            "MAX({first}, {second}, {third})",
            {"first": Decimal("1"), "second": None, "third": Decimal("3")},
            Decimal("3"),
        ),
        ("SUM(0.1, 0.2, {blank})", {"blank": None}, Decimal("0.3")),
        ("AVG(0.1, 0.2, {blank})", {"blank": None}, Decimal("0.15")),
        ("SUM({blank}, {empty})", {"blank": None, "empty": "  "}, None),
        ("MEDIAN(3, 1, 2)", {}, Decimal("2")),
        ("MEDIAN(1, 2, 3, 4)", {}, Decimal("2.5")),
        ("MEDIAN({blank}, {empty})", {"blank": None, "empty": None}, None),
        ("VAR(1, 3)", {}, Decimal("2")),
        ("VARP(1, 3)", {}, Decimal("1")),
        ("VARP(2)", {}, Decimal("0")),
        ("VAR(1, {blank})", {"blank": None}, None),
        ("VARP({blank}, {empty})", {"blank": None, "empty": None}, None),
        ("STDEV(1, 3)", {}, Decimal("1.414213562373095048801688724")),
        ("STDEV(1, {blank})", {"blank": None}, None),
    ],
)
def test_decimal_scalar_aggregates_skip_blanks_and_stay_exact(
    expression: str, values: dict[str, object], expected: object
) -> None:
    """验证标量聚合函数跳过空值并保持精确计算。

    Args: expression, values, expected。
    """
    assert evaluate_metrics(expression, values) == expected


def test_trig_and_constants_return_finite_decimals() -> None:
    """验证三角函数与数学常量返回有限十进制数或空值。"""
    assert evaluate_metrics("SIN(RADIANS(90))", {}) == Decimal("1")
    assert evaluate_metrics("COS(0)", {}) == Decimal("1")
    assert evaluate_metrics("SIN(0)", {}) == Decimal("0")
    assert evaluate_metrics("DEGREES(ATAN2(1, 0))", {}) == Decimal("90")
    assert evaluate_metrics("PI()", {}) == Decimal("3.141592653589793")
    assert evaluate_metrics("E()", {}) == Decimal("2.718281828459045")
    assert evaluate_metrics("SIN({blank})", {"blank": None}) is None
    assert evaluate_metrics("SINH(1000)", {}) is None
    assert evaluate_metrics("SIN({value})", {"value": Decimal("0")}) == Decimal(
        "0"
    )


@pytest.mark.parametrize(
    ("expression", "values", "expected"),
    [
        (
            "COALESCE({blank}, {second}, 0)",
            {"blank": None, "second": Decimal("5")},
            Decimal("5"),
        ),
        ("COALESCE({blank}, {empty})", {"blank": None, "empty": None}, None),
        ("NOT(True)", {}, False),
        ("NOT({blank})", {"blank": None}, None),
        ("not False", {}, True),
        ("not {blank}", {"blank": None}, None),
        ("ISBLANK({blank})", {"blank": None}, True),
        ("ISBLANK(0)", {}, False),
        ("IF(True, '甲', {bad} - 1)", {"bad": "文本"}, "甲"),
        ("IF(False, {bad} - 1, '乙')", {"bad": "文本"}, "乙"),
        ("IF({blank}, 1, 2)", {"blank": None}, None),
        ("'甲' if True else '乙'", {}, "甲"),
        ("'甲' if False else '乙'", {}, "乙"),
        ("'甲' if {blank} else '乙'", {"blank": None}, None),
        ("IFS(False, 1, True, 2, 3)", {}, Decimal("2")),
        ("IFS(False, 1, False, 2, 3)", {}, Decimal("3")),
        ("IFS({blank}, 1, True, 2, 3)", {"blank": None}, None),
        ("AND(False, {bad} - 1 > 0)", {"bad": "文本"}, False),
        ("OR(True, {bad} - 1 > 0)", {"bad": "文本"}, True),
        ("AND(True, {blank})", {"blank": None}, None),
        ("OR(False, {blank})", {"blank": None}, None),
        ("True and False", {}, False),
        ("False or True", {}, True),
        ("OR(ISBLANK({blank}), {blank} == 0)", {"blank": None}, True),
    ],
)
def test_logic_and_lazy_branches_follow_three_valued_semantics(
    expression: str, values: dict[str, object], expected: object
) -> None:
    """验证逻辑运算与条件分支遵循三值语义并按需惰性求值。

    Args: expression, values, expected。
    """
    assert evaluate_metrics(expression, values) == expected


@pytest.mark.parametrize(
    ("expression", "values", "expected"),
    [
        ("0 < {value} < 10", {"value": Decimal("5")}, True),
        ("0 < {value} < 10", {"value": Decimal("20")}, False),
        ("0 < {value} < 10", {"value": None}, None),
        ("{left} == {right}", {"left": "001", "right": "001"}, True),
        ("{left} != {right}", {"left": "001", "right": "002"}, True),
        ("{left} < {right}", {"left": "a", "right": "b"}, True),
        ("{left} <= {right}", {"left": "a", "right": "a"}, True),
        ("{left} > {right}", {"left": "b", "right": "a"}, True),
        ("{left} >= {right}", {"left": "b", "right": "b"}, True),
        ("{left} == 0.3", {"left": "0.3"}, True),
        ("{left} == 0", {"left": "  "}, None),
    ],
)
def test_comparisons_support_chained_decimal_and_string_order(
    expression: str, values: dict[str, object], expected: object
) -> None:
    """验证比较运算支持链式十进制比较与字符串序。

    Args: expression, values, expected。
    """
    assert evaluate_metrics(expression, values) == expected


def test_value_conversion_and_truthy_cover_all_input_types() -> None:
    """验证数值转换、常量校验与真值判定覆盖各类输入与边界。"""
    assert to_decimal(True) == Decimal(1)
    assert to_decimal(False) == Decimal(0)
    assert to_decimal(3) == Decimal(3)
    assert to_decimal(1.25) == Decimal("1.25")
    assert to_decimal(float("inf")) is None
    assert to_decimal(Decimal("NaN")) is None
    assert to_decimal(Decimal("-0.0")) == Decimal(0)
    assert to_decimal(" 2.5 ") == Decimal("2.5")
    assert to_decimal("  ") is None
    assert to_decimal("nan") is None
    with pytest.raises(FormulaError, match="非数字值"):
        to_decimal("停机")
    with pytest.raises(FormulaError, match="不支持的值类型"):
        to_decimal([1, 2])
    with pytest.raises(FormulaError, match="超出可表示范围"):
        to_decimal(OVERSIZED_INTEGER)
    with pytest.raises(FormulaError, match="超出可表示范围"):
        to_decimal(Decimal("1E+400"))

    assert finite_decimal_constant(True) is True
    assert finite_decimal_constant("文本") == "文本"
    assert finite_decimal_constant(None) is None
    assert finite_decimal_constant(0.1) == Decimal("0.1")
    with pytest.raises(FormulaError, match="超出可表示范围"):
        finite_decimal_constant(float("inf"))
    with pytest.raises(FormulaError, match="超出可表示范围"):
        finite_decimal_constant(OVERSIZED_INTEGER)

    assert truthy(Decimal("0")) is False
    assert truthy(Decimal("2")) is True
    assert truthy(Decimal("NaN")) is None
    assert truthy(0) is False
    assert truthy(1.5) is True
    assert truthy(float("nan")) is None
    assert truthy("0") is False
    assert truthy("停机") is True
    assert truthy("inf") is None
    assert truthy([1]) is True
    assert truthy([]) is False
    assert decimal_context().prec == 28
