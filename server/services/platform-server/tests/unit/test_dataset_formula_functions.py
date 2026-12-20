"""验证标量数学函数、统计函数、比较运算与空值传播契约。

定义域外或溢出场景返回空值而非抛出异常（见 docs/DATASET_DESIGN.md §5.5）。
"""

import math

import pytest

from platform_server.apps.dataset.formula import (
    EvalContext,
    FormulaError,
    evaluate,
    parse_formula,
)


def compute(source: str, **values: object) -> object:
    """按给定行值计算公式结果。

    Args: source, values。
    """
    return evaluate(parse_formula(source), EvalContext(values=dict(values)))


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("ABS(-3)", 3.0),
        ("CEIL(1.2)", 2.0),
        ("FLOOR(1.8)", 1.0),
        ("TRUNC(-2.7)", -2.0),
        ("ROUND(1.234, 2)", 1.23),
        ("ROUND(1.6)", 2.0),
        ("SQRT(9)", 3.0),
        ("POW(2, 10)", 1024.0),
        ("SIGN(-5)", -1.0),
        ("SIGN(0)", 0.0),
        ("CLAMP(120, 0, 100)", 100.0),
        ("HYPOT(3, 4)", 5.0),
    ],
)
def test_the_basic_maths_compute_what_their_names_say(
    source: str, expected: float
) -> None:
    """验证基础数学函数按预期计算数值结果。

    Args: source, expected。
    """
    assert compute(source) == expected


def test_the_sign_of_negative_zero_is_zero() -> None:
    """验证负零的符号函数结果为零。"""
    assert compute("SIGN(-0.0)") == 0.0


@pytest.mark.parametrize(
    "places",
    [None, "", "   ", float("nan"), float("inf")],
    ids=["none", "empty", "spaces", "nan", "inf"],
)
def test_rounding_with_an_explicit_blank_digit_count_propagates_blank(
    places: object,
) -> None:
    """验证显式传入空小数位数时 ROUND 返回空值。

    Args: places。
    """
    assert compute("ROUND(1.6, {n})", n=places) is None


def test_rounding_with_omitted_or_zero_digit_count_rounds_to_integer() -> None:
    """验证省略或传入零小数位数时 ROUND 取整。"""
    assert compute("ROUND(1.6)") == 2.0
    assert compute("ROUND(1.6, 0)") == 2.0
    assert compute("ROUND(1.6, {n})", n="0") == 2.0


def test_a_negative_square_root_is_blank_rather_than_an_error() -> None:
    """验证负数开平方根返回空值。"""
    assert compute("SQRT(-1)") is None


@pytest.mark.parametrize(
    "source", ["LN(0)", "LN(-1)", "LOG10(0)", "LOG2(0)", "ASIN(2)", "ACOS(2)"]
)
def test_out_of_domain_calls_are_blank(source: str) -> None:
    """验证超出定义域的对数与反三角函数调用返回空值。

    Args: source。
    """
    assert compute(source) is None


def test_a_one_argument_log_is_the_natural_log() -> None:
    """验证单参数 LOG 计算自然对数。"""
    assert compute("LOG(E())") == pytest.approx(1.0)


def test_a_two_argument_log_takes_the_base_it_is_given() -> None:
    """验证双参数 LOG 使用指定底数计算对数。"""
    assert compute("LOG(8, 2)") == pytest.approx(3.0)


@pytest.mark.parametrize("base", ["0", "1", "-2"])
def test_an_undefined_logarithm_base_is_blank(base: str) -> None:
    """验证非法对数底数返回空值。

    Args: base。
    """
    assert compute(f"LOG(8, {base})") is None


def test_a_blank_base_makes_the_logarithm_blank() -> None:
    """验证对数底数为空时返回空值。"""
    assert compute("LOG(8, {b})", b=None) is None


def test_an_overflowing_exponential_is_blank() -> None:
    """验证指数函数溢出时返回空值。"""
    assert compute("EXP(100000)") is None


def test_the_constants_are_zero_argument_functions() -> None:
    """验证 PI 与 E 为无参常量函数。"""
    assert compute("PI()") == pytest.approx(math.pi)
    assert compute("E()") == pytest.approx(math.e)


def test_the_trigonometric_family_works_in_radians() -> None:
    """验证三角函数与双曲函数按弧度制计算。"""
    assert compute("SIN(RADIANS(90))") == pytest.approx(1.0)
    assert compute("DEGREES(ATAN2(1, 0))") == pytest.approx(90.0)
    assert compute("COS(0)") == pytest.approx(1.0)
    assert compute("TAN(0)") == pytest.approx(0.0)
    assert compute("ATAN(0)") == pytest.approx(0.0)
    assert compute("SINH(0)") == pytest.approx(0.0)
    assert compute("COSH(0)") == pytest.approx(1.0)
    assert compute("TANH(0)") == pytest.approx(0.0)


def test_the_modulus_takes_the_sign_of_the_divisor() -> None:
    """验证 MOD 函数与取模运算符保持同号口径。"""
    assert compute("MOD(-1, 3)") == 2.0
    assert compute("-1 % 3") == 2.0


def test_a_zero_divisor_is_blank_in_both_spellings() -> None:
    """验证除数为零时各类除法与取模均返回空值。"""
    assert compute("MOD(1, 0)") is None
    assert compute("1 % 0") is None
    assert compute("1 / 0") is None
    assert compute("1 // 0") is None


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("MIN({a}, {b}, {c})", 1.0),
        ("MAX({a}, {b}, {c})", 3.0),
        ("SUM({a}, {b}, {c})", 4.0),
        ("AVG({a}, {b}, {c})", 2.0),
    ],
)
def test_the_scalar_aggregates_skip_blanks(
    source: str, expected: float
) -> None:
    """验证标量聚合函数忽略空值参数。

    Args: source, expected。
    """
    assert compute(source, a=1, b=None, c=3) == expected


def test_a_scalar_aggregate_over_nothing_but_blanks_is_blank() -> None:
    """验证全部参数为空时标量聚合返回空值。"""
    assert compute("SUM({a}, {b})", a=None, b="  ") is None


def test_the_median_of_an_even_count_averages_the_middle_pair() -> None:
    """验证偶数个数值的中位数取中间两值平均。"""
    assert compute("MEDIAN(1, 2, 3, 4)") == 2.5


def test_the_median_of_an_odd_count_is_the_middle_value() -> None:
    """验证奇数个数值的中位数取排序中间值。"""
    assert compute("MEDIAN(3, 1, 2)") == 2.0


def test_the_median_of_nothing_is_blank() -> None:
    """验证全部参数为空时中位数返回空值。"""
    assert compute("MEDIAN({a}, {b})", a=None, b=None) is None


def test_the_sample_statistics_need_two_values() -> None:
    """验证样本方差与标准差在不足两个有效值时返回空值。"""
    assert compute("STDEV(1, {a})", a=None) is None
    assert compute("VAR(1, {a})", a=None) is None


def test_the_population_variance_settles_for_one_value() -> None:
    """验证单个有效值的总体方差返回零。"""
    assert compute("VARP(2)") == 0.0


def test_the_population_variance_of_nothing_is_blank() -> None:
    """验证全部参数为空时总体方差返回空值。"""
    assert compute("VARP({a}, {b})", a=None, b=None) is None


def test_the_sample_statistics_divide_by_one_less() -> None:
    """验证样本统计与总体方差按各自口径计算结果。"""
    assert compute("VAR(1, 3)") == 2.0
    assert compute("STDEV(1, 3)") == pytest.approx(math.sqrt(2.0))
    assert compute("VARP(1, 3)") == 1.0


def test_coalesce_returns_the_first_value_that_is_not_null() -> None:
    """验证 COALESCE 返回首个非 None 参数值。"""
    assert compute("COALESCE({a}, {b}, 0)", a=None, b=5) == 5


def test_coalesce_reads_whitespace_as_a_value_unlike_everywhere_else() -> None:
    """验证 COALESCE 将空白字符串视为有效非空值。"""
    assert compute("COALESCE({a}, 9)", a="  ") == "  "


def test_arithmetic_propagates_blanks_instead_of_reading_them_as_zero() -> None:
    """验证算术运算传播空值而非将其视为零。"""
    assert compute("{a} - {b}", a=5, b=None) is None


def test_a_type_mismatch_is_a_real_error() -> None:
    """验证非数字参与算术运算时抛出公式错误。"""
    with pytest.raises(FormulaError, match="非数字值"):
        compute("{a} - 1", a="abc")


def test_unary_signs_go_through_the_numeric_reading() -> None:
    """验证一元正负号按数值解析与空值传播规则计算。"""
    assert compute("-{a}", a=3) == -3.0
    assert compute("+{a}", a=3) == 3.0
    assert compute("-{a}", a=None) is None


def test_chained_comparison_stops_at_the_first_failing_link() -> None:
    """验证链式比较返回布尔结果并在首个不满足处判定为假。"""
    assert compute("0 < {a} < 100", a=5) is True
    assert compute("0 < {a} < 100", a=500) is False


def test_a_blank_anywhere_in_a_chain_makes_it_unknown() -> None:
    """验证链式比较中存在空值时返回空值。"""
    assert compute("0 < {a} < 100", a=None) is None


def test_two_strings_compare_lexicographically() -> None:
    """验证字符串之间按字典序比较。"""
    assert compute("{a} < {b}", a="abc", b="abd") is True
    assert compute("{a} == {b}", a="x", b="x") is True
    assert compute("{a} != {b}", a="x", b="y") is True


def test_a_string_against_a_number_goes_through_the_numeric_reading() -> None:
    """验证数字文本与数值比较时按数值口径判定。"""
    assert compute("{a} >= 2", a="2") is True
    assert compute("{a} <= 2", a="2") is True
    assert compute("{a} > 2", a="3") is True


def test_a_power_that_overflows_is_blank() -> None:
    """验证幂运算溢出时返回空值。"""
    assert compute("POW(10, 400)") is None
    assert compute("10 ** 400") is None


@pytest.mark.parametrize(
    "source", ["(0 - 4) ** 0.5", "{x} ** 0.5", "{x} ** (1 / 3)"]
)
def test_a_negative_base_with_a_fractional_exponent_is_blank(
    source: str,
) -> None:
    """验证负数底数的小数次幂返回空值。

    Args: source。
    """
    assert compute(source, x=-4.0) is None


def test_powers_inside_the_domain_keep_their_values() -> None:
    """验证定义域内幂运算保留结果且零的负次幂返回空值。"""
    assert compute("{x} ** 2", x=-3.0) == 9.0
    assert compute("{x} ** 0.5", x=4.0) == 2.0
    assert compute("{x} ** -1", x=0.0) is None


@pytest.mark.parametrize(
    "source",
    [
        "SUM(1.7e308, 1.7e308)",
        "AVG(1.7e308, 1.7e308)",
        "MEDIAN(1.7e308, 1.7e308)",
        "VAR(1e200, -1e200)",
        "VARP(1e200, -1e200)",
        "STDEV(1e200, -1e200)",
    ],
)
def test_an_aggregate_that_overflows_is_blank(source: str) -> None:
    """验证标量聚合与统计函数溢出时返回空值。

    Args: source。
    """
    assert compute(source) is None


def test_a_rounding_that_overflows_is_blank() -> None:
    """验证 ROUND 数值溢出时返回空值。"""
    assert compute("ROUND(1.7e308, -308)") is None


@pytest.mark.parametrize(
    ("value", "places", "expected"),
    [
        (2.5, 0, 3.0),
        (-2.5, 0, -3.0),
        (2.675, 2, 2.68),
        (-2.675, 2, -2.68),
        (125, -1, 130.0),
        (-125, -1, -130.0),
        (0.045, 2, 0.05),
        (4.49, 0, 4.0),
        (1.25, 1.9, 1.3),
        (1.25, 1e30, 1.25),
        (1.25, -1e30, 0.0),
        (1.7976931348623157e308, -308, None),
    ],
)
def test_round_uses_decimal_halves(
    value: float, places: float, expected: float | None
) -> None:
    """验证 ROUND 采用十进制四舍五入语义及极端位数边界。

    Args: value, places, expected。
    """
    assert compute("ROUND({x}, {n})", x=value, n=places) == expected
