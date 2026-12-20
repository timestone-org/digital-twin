"""验证公式解析器的语法白名单、引用识别、依赖抽取与错误提示契约。"""

import ast

import pytest

from platform_server.apps.dataset.formula import (
    FormulaError,
    ParsedFormula,
    PrevRef,
    parse_formula,
)
from platform_server.apps.dataset.formula.parser import collect_arms

DEEP_NESTING = 400  # 深层嵌套用例基数


def deps_of(source: str) -> dict[str, object]:
    """解析公式并返回序列化后的依赖字典。

    Args: source。
    """
    return parse_formula(source).deps.to_json()


def test_a_blank_source_is_rejected() -> None:
    """验证空白公式文本被拒绝。"""
    with pytest.raises(FormulaError, match="不能为空"):
        parse_formula("   ")


def test_a_syntax_error_becomes_a_formula_error() -> None:
    """验证语法错误转换为公式错误。"""
    with pytest.raises(FormulaError, match="语法错误"):
        parse_formula("{a} +")


@pytest.mark.parametrize(
    ("source", "hint"),
    [
        ("{a} - (", "括号没有闭合"),
        ("{a})", "多了一个右括号"),
        ("({a}]", "括号不配对"),
        ("'abc", "引号没有闭合"),
        ("{a} +", "写法有误"),
    ],
)
def test_a_syntax_error_speaks_chinese(source: str, hint: str) -> None:
    """验证语法错误输出中文提示信息。

    Args: source, hint。
    """
    with pytest.raises(FormulaError) as caught:
        parse_formula(source)
    message = str(caught.value)
    assert hint in message
    assert not any("a" <= char.lower() <= "z" for char in message)


def test_deep_nesting_becomes_a_formula_error_not_a_crash() -> None:
    """验证过深嵌套表达式转换为公式错误而非栈溢出。"""
    with pytest.raises(FormulaError, match="嵌套过深"):
        parse_formula("1" + "+1" * (DEEP_NESTING * 20))


@pytest.mark.parametrize(
    "source",
    [
        "{a}[0]",
        "{a}.real",
        "[{a}]",
        "{{'k': {a}}}",
        "(x for x in [1])",
        "f'{1}'",
        "lambda: 1",
        "{a} is None",
        "{a} in [1]",
        "{a} & 1",
        "(y := 1)",
    ],
)
def test_unsafe_constructs_are_rejected(source: str) -> None:
    """验证白名单外的语法结构均被拒绝。

    Args: source。
    """
    with pytest.raises(FormulaError):
        parse_formula(source)


def test_a_bare_identifier_is_rejected() -> None:
    """验证裸标识符被拒绝。"""
    with pytest.raises(FormulaError, match="未知标识符"):
        parse_formula("PI")


def test_an_unknown_function_lists_what_is_available() -> None:
    """验证调用未知函数时抛出公式错误。"""
    with pytest.raises(FormulaError, match="未知函数 'NOPE'"):
        parse_formula("NOPE(1)")


def test_keyword_arguments_are_rejected() -> None:
    """验证函数调用中的关键字参数被拒绝。"""
    with pytest.raises(FormulaError, match="关键字参数"):
        parse_formula("ROUND({a}, n=2)")


def test_an_attribute_call_is_rejected() -> None:
    """验证属性形式的函数调用被拒绝。"""
    with pytest.raises(FormulaError, match="不支持属性调用"):
        parse_formula("math.floor({a})")


def test_an_empty_column_reference_is_rejected() -> None:
    """验证空列名引用被拒绝。"""
    with pytest.raises(FormulaError, match="列名不能为空"):
        parse_formula("{ } + 1")


def test_a_column_key_carrying_a_formula_token_is_rejected() -> None:
    """验证包含非法字符的列标识引用被拒绝。"""
    with pytest.raises(FormulaError, match="列标识不能含"):
        parse_formula("{a b} + 1")


def test_the_same_column_referenced_twice_shares_one_dependency() -> None:
    """验证重复引用的同列在依赖列表中仅保留一项。"""
    assert deps_of("{a} + {a}")["same_row"] == ["a"]


def test_arithmetic_collects_every_column_it_reads() -> None:
    """验证算术表达式收集全部参与计算的同行依赖列。"""
    assert deps_of("{进水} - {出水}")["same_row"] == ["出水", "进水"]


def test_a_string_literal_holding_braces_is_not_a_column_reference() -> None:
    """验证字符串字面量内的花括号不识别为列引用。"""
    parsed = parse_formula("IF({a} > 0, '{x}', '')")
    assert sorted(parsed.deps.same_row) == ["a"]


def test_a_string_literal_holding_an_at_sign_is_not_a_library_call() -> None:
    """验证字符串字面量内的 @ 符号不识别为库公式调用。"""
    parsed = parse_formula("IF({a} > 0, '@x', '')")
    assert sorted(parsed.deps.same_row) == ["a"]


def test_a_bare_at_sign_points_at_the_missing_parentheses() -> None:
    """验证缺少括号的库公式调用提示补齐括号。"""
    with pytest.raises(FormulaError, match="调用库公式要带括号"):
        parse_formula("@某公式 + 1")


def test_prev_defaults_to_one_step_back() -> None:
    """验证 PREV 未指定步数时默认回溯一步。"""
    assert parse_formula("PREV({a})").deps.prev == {PrevRef(key="a", steps=1)}


def test_prev_takes_an_integer_literal_and_rejects_a_boolean() -> None:
    """验证 PREV 拒绝布尔值作为步数参数。"""
    with pytest.raises(FormulaError, match="正整数字面量"):
        parse_formula("PREV({a}, True)")


def test_prev_rejects_an_expression_as_its_step_count() -> None:
    """验证 PREV 拒绝非常量表达式作为步数参数。"""
    with pytest.raises(FormulaError, match="正整数字面量"):
        parse_formula("PREV({a}, {b})")


@pytest.mark.parametrize("steps", [0, 101])
def test_prev_bounds_its_step_count(steps: int) -> None:
    """验证 PREV 步数超出允许范围时报错。

    Args: steps。
    """
    with pytest.raises(FormulaError, match=r"1\.\.100"):
        parse_formula(f"PREV({{a}}, {steps})")


def test_prev_rejects_a_cross_table_column() -> None:
    """验证 PREV 拒绝跨表列引用。"""
    with pytest.raises(FormulaError, match="PREV"):
        parse_formula("PREV({other.a})")


def test_prev_needs_a_bare_column_reference() -> None:
    """验证 PREV 参数必须是裸列引用。"""
    with pytest.raises(FormulaError, match="必须是列引用"):
        parse_formula("PREV({a} + 1)")


def test_a_window_call_needs_exactly_a_column_and_a_literal() -> None:
    """验证窗口聚合函数要求精确的列与窗口参数个数。"""
    with pytest.raises(FormulaError, match="SUM_OVER 用法"):
        parse_formula("SUM_OVER({a})")


def test_a_window_length_must_be_a_string_literal() -> None:
    """验证窗口长度参数必须是字符串字面量。"""
    with pytest.raises(FormulaError, match="字符串字面量"):
        parse_formula("SUM_OVER({a}, {b})")


def test_a_whole_column_call_takes_exactly_one_column() -> None:
    """验证整列聚合函数只接受单个列参数。"""
    with pytest.raises(FormulaError, match="MIN_ALL 用法"):
        parse_formula("MIN_ALL({a}, {b})")


def test_the_column_argument_of_a_window_never_enters_the_same_row_set() -> (
    None
):
    """验证窗口聚合的列参数不进入同行依赖集合。"""
    parsed = parse_formula("SUM_OVER({累计}, '1y')")
    assert parsed.deps.same_row == set()
    assert parsed.deps.referenced_keys == {"累计"}


def test_a_cross_table_reference_never_enters_the_same_row_set() -> None:
    """验证跨表引用不进入同行依赖集合并记录表编码。"""
    parsed = parse_formula("{output.产量} * 0.9")
    assert parsed.deps.same_row == set()
    assert parsed.deps.external_table_codes == {"output"}


def test_a_cross_table_reference_is_excluded_from_the_known_column_check() -> (
    None
):
    """验证跨表引用不参与本表已知列名校验。"""
    parsed = parse_formula("{energy} + {other.x}", {"energy"})
    assert parsed.deps.referenced_keys == {"energy"}


def test_an_unknown_column_names_itself() -> None:
    """验证引用未知列名时报错指明缺失列。"""
    with pytest.raises(FormulaError, match="引用了不存在的列：乙"):
        parse_formula("{甲} + {乙}", {"甲"})


def test_a_cross_table_column_key_is_still_validated() -> None:
    """验证跨表引用中的非法列标识仍被校验拒绝。"""
    with pytest.raises(FormulaError, match="跨表引用"):
        parse_formula("{other.a b} + 1")


def test_ifs_demands_an_odd_argument_count() -> None:
    """验证 IFS 要求奇数个参数以保证存在兜底分支。"""
    with pytest.raises(FormulaError, match="必须是奇数"):
        parse_formula("IFS({a} > 0, 1, {b} > 0, 2)")


def test_arity_errors_name_the_expected_range() -> None:
    """验证参数数量错误提示预期与实际数量。"""
    with pytest.raises(FormulaError, match=r"ABS 需要 1 个参数，实际 2 个"):
        parse_formula("ABS(1, 2)")


def test_an_unbounded_arity_reads_as_a_range() -> None:
    """验证无上限函数参数个数错误显示范围提示。"""
    with pytest.raises(FormulaError, match=r"1~不限"):
        parse_formula("SUM()")


@pytest.mark.parametrize(
    ("source", "hint"),
    [
        ("MIN({值})", "MIN_ALL"),
        ("MAX({值})", "MAX_ALL"),
        ("SUM({值})", "SUM_ALL"),
        ("AVG({值})", "AVG_ALL"),
    ],
)
def test_a_scalar_aggregate_over_one_column_points_at_the_whole_column_form(
    source: str, hint: str
) -> None:
    """验证单列标量聚合提示改用对应整列聚合函数。

    Args: source, hint。
    """
    with pytest.raises(FormulaError, match=hint):
        parse_formula(source)


@pytest.mark.parametrize("name", ["MEDIAN", "STDEV", "VAR", "VARP"])
def test_a_statistic_over_one_column_asks_for_more_values(name: str) -> None:
    """验证单列统计函数调用提示传入多个值。

    Args: name。
    """
    with pytest.raises(FormulaError, match="请把要一起统计的几列都列进来"):
        parse_formula(f"{name}({{值}})")


@pytest.mark.parametrize("source", ["MIN({a}, {b})", "MIN(5)", "MIN({a} + 1)"])
def test_the_single_column_guard_only_fires_on_a_bare_single_reference(
    source: str,
) -> None:
    """验证单列校验仅针对单个裸列引用触发。

    Args: source。
    """
    assert isinstance(parse_formula(source), ParsedFormula)


def test_the_persisted_dependency_shape_is_deterministically_sorted() -> None:
    """验证依赖序列化结果顺序确定且不受书写顺序影响。"""
    first = deps_of("SUM_OVER({b}, '1h') + SUM_OVER({a}, '1h')")
    second = deps_of("SUM_OVER({a}, '1h') + SUM_OVER({b}, '1h')")
    assert first == second


def test_every_reference_kind_lands_in_its_own_bucket() -> None:
    """验证各类引用分别归入依赖对象的对应字段。"""
    parsed = parse_formula(
        "IFS(ALL_ZERO_OVER({产量}, '12mo'), 0, ISBLANK({产量}), 0, "
        "{能耗} / {产量} - PREV({能耗}) / AVG_ALL({能耗}) "
        "+ {out.基准} * SUM_OVER({out.产量}, '3月'))"
    )
    assert parsed.deps.to_json() == {
        "model": [],
        "same_row": ["产量", "能耗"],
        "prev": [{"key": "能耗", "steps": 1}],
        "window": [
            {"func": "ALL_ZERO_OVER", "key": "产量", "window": "12mo"},
            {"func": "SUM_OVER", "key": "out.产量", "window": "3mo"},
        ],
        "whole": [{"func": "AVG_ALL", "key": "能耗"}],
        "external": [{"table": "out", "key": "基准"}],
        "referenced_keys": ["产量", "能耗"],
    }


def test_the_parsed_tree_is_a_real_python_expression() -> None:
    """验证解析产物包含有效的表达式语法树。"""
    assert isinstance(parse_formula("{a} + 1").tree, ast.Expression)


def test_collect_arms_flattens_only_the_otherwise_slot() -> None:
    """验证 collect_arms 仅展平否则槽位内的嵌套条件。"""
    tree = parse_formula("IF({a}, IF({b}, 1, 2), 3)").tree
    arms: list[tuple[ast.expr, ast.expr]] = []
    otherwise = collect_arms(tree.body, arms)
    assert len(arms) == 1
    assert isinstance(otherwise, ast.Constant)


def test_collect_arms_returns_its_input_when_there_is_nothing_to_flatten() -> (
    None
):
    """验证无嵌套条件时 collect_arms 原样返回输入节点。"""
    tree = parse_formula("{a} + 1").tree
    arms: list[tuple[ast.expr, ast.expr]] = []
    assert collect_arms(tree.body, arms) is tree.body
    assert arms == []
