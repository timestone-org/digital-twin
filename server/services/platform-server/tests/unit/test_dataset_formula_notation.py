"""验证公式记号树生成、文本排版、优先级括号与异常降级契约。"""

from typing import Any

import pytest

from platform_server.apps.dataset.formula import (
    ColumnLabel,
    FormulaError,
    NotationNode,
    TableLabels,
    parse_formula,
    to_notation,
    to_plain_text,
)
from platform_server.apps.dataset.formula.notation import _Builder

LABELS = {  # 示例本表列显示标签
    "进水": ColumnLabel(name="进水量", unit="m³"),
    "出水": ColumnLabel(name="出水量", unit="m³"),
}
TABLES = {  # 示例跨表列显示标签
    "src": TableLabels(name="产量表", columns={"产量": ColumnLabel("日产量")})
}
MANY_ARMS = 120  # 多分支渲染用例档数


def tree_of(source: str) -> NotationNode:
    """将公式解析并渲染为记号树。

    Args: source。
    """
    return to_notation(parse_formula(source), LABELS, TABLES)


def text_of(source: str) -> str:
    """将公式渲染为单行可读文本。

    Args: source。
    """
    return to_plain_text(tree_of(source))


def test_a_column_renders_as_its_display_name() -> None:
    """验证已登记列渲染为其显示名称与单位。"""
    assert tree_of("{进水}") == {
        "t": "col",
        "name": "进水量",
        "unit": "m³",
        "key": "进水",
    }


def test_a_column_without_metadata_falls_back_to_its_key() -> None:
    """验证未登记列回退显示其列键。"""
    assert tree_of("{未登记}") == {
        "t": "col",
        "name": "未登记",
        "unit": None,
        "key": "未登记",
    }


def test_a_cross_table_column_shows_which_table_it_came_from() -> None:
    """验证跨表列渲染包含来源表名与列名。"""
    assert tree_of("{src.产量}") == {
        "t": "ext",
        "table": "产量表",
        "table_code": "src",
        "name": "日产量",
        "unit": None,
        "key": "产量",
    }
    assert text_of("{src.产量}") == "产量表·日产量"


def test_an_unlabelled_cross_table_column_falls_back_to_its_codes() -> None:
    """验证未登记标签的跨表列回退显示表编码与列键。"""
    assert text_of("{other.x}") == "other·x"


def test_division_becomes_a_fraction_rather_than_a_binary_operator() -> None:
    """验证真除法渲染为分式节点。"""
    assert tree_of("{进水} / {出水}")["t"] == "frac"


def test_arithmetic_uses_typographic_symbols() -> None:
    """验证算术运算符渲染为对应的排版符号。"""
    assert tree_of("{进水} - {出水}")["op"] == "−"
    assert tree_of("{进水} * {出水}")["op"] == "×"
    assert tree_of("{进水} % {出水}")["op"] == "mod"
    assert tree_of("{进水} // {出水}")["op"] == "整除"


def test_comparisons_use_typographic_symbols() -> None:
    """验证比较运算符渲染为对应的排版符号。"""
    assert tree_of("{进水} != 1")["op"] == "≠"
    assert tree_of("{进水} <= 1")["op"] == "≤"
    assert tree_of("{进水} >= 1")["op"] == "≥"
    assert tree_of("{进水} == 1")["op"] == "="


def test_a_chained_comparison_flattens_into_a_conjunction() -> None:
    """验证链式比较渲染为逻辑合取节点。"""
    node = tree_of("0 < {进水} < 10")
    assert node["t"] == "logic"
    assert node["op"] == "且"
    assert len(node["args"]) == 2


def test_both_spellings_of_a_power_draw_the_same_node() -> None:
    """验证幂运算符与 POW 函数渲染为同类幂节点。"""
    assert tree_of("{进水} ** 2")["t"] == "pow"
    assert tree_of("POW({进水}, 2)")["t"] == "pow"


def test_a_square_root_gets_its_own_node() -> None:
    """验证 SQRT 渲染为独立的根号节点。"""
    assert tree_of("SQRT({进水})")["t"] == "sqrt"


def test_a_scalar_function_carries_a_chinese_label() -> None:
    """验证标量函数记号节点附带中文显示标签。"""
    node = tree_of("ABS({进水})")
    assert (node["t"], node["name"], node["label"]) == ("fn", "ABS", "绝对值")


def test_an_unlabelled_function_falls_back_to_its_name() -> None:
    """验证函数渲染输出其对应的中文说明标签。"""
    assert tree_of("COALESCE({进水}, 0)")["label"] == "取第一个非空"


def test_a_window_aggregate_shows_the_span_it_covers() -> None:
    """验证窗口聚合节点包含符号、中文时间窗与规范化参数。"""
    node = tree_of("SUM_OVER({进水}, '3月')")
    assert node["t"] == "agg"
    assert node["sym"] == "Σ"
    assert node["label"] == "近 3 个月"
    assert node["func"] == "SUM_OVER"
    assert node["window"] == "3mo"


def test_a_whole_column_aggregate_says_whole_table() -> None:
    """验证整列聚合节点标注为全表且无时间窗口。"""
    node = tree_of("SUM_ALL({进水})")
    assert (node["label"], node["window"]) == ("全表", None)


def test_a_cross_row_reference_says_how_far_back_it_reaches() -> None:
    """验证跨行引用文本显示回溯步数。"""
    assert text_of("PREV({进水})") == "上一条的 进水量"
    assert text_of("PREV({进水}, 3)") == "上一条的 进水量 第3条"


def test_a_negation_and_a_logical_not_get_different_nodes() -> None:
    """验证算术取负与逻辑取反渲染为不同节点类型。"""
    assert tree_of("-{进水}")["t"] == "neg"
    assert tree_of("not {进水}")["t"] == "not"


def test_a_unary_plus_is_passed_through() -> None:
    """验证一元正号直接透传其操作数节点。"""
    assert tree_of("+{进水}")["t"] == "col"


def test_a_number_that_is_whole_loses_its_decimal_tail() -> None:
    """验证整数浮点值渲染时省略小数末尾零。"""
    assert tree_of("3600.0")["v"] == "3600"
    assert tree_of("1.5")["v"] == "1.5"


def test_a_string_literal_renders_as_itself() -> None:
    """验证字符串字面量渲染为文本节点。"""
    assert tree_of("'停机'") == {"t": "text", "v": "停机"}


@pytest.mark.parametrize(
    ("source", "shown", "raw"),
    [("True", "是", True), ("False", "否", False), ("None", "空", None)],
)
def test_booleans_and_blanks_carry_the_raw_value_they_render(
    source: str, shown: str, raw: object
) -> None:
    """验证布尔与空值节点同时保留展示文本和原始值。

    Args: source, shown, raw。
    """
    node = tree_of(source)
    assert node["v"] == shown
    assert node["raw"] is raw


def test_a_single_branch_renders_as_one_arm() -> None:
    """验证单层条件表达式渲染为单分支节点。"""
    node = tree_of("IF({进水} > 1, 1, 0)")
    assert node["t"] == "cases"
    assert len(node["arms"]) == 1
    assert node["arms"][0]["t"] == "arm"


def test_nested_branches_in_the_otherwise_slot_flatten_into_parallel_arms() -> (
    None
):
    """验证否则分支内的嵌套条件展平为并列分支。"""
    node = tree_of("IF({进水} > 2, 2, IF({进水} > 1, 1, 0))")
    assert len(node["arms"]) == 2


def test_a_branch_nested_in_a_value_slot_stays_nested() -> None:
    """验证结果分支内的嵌套条件保持嵌套结构。"""
    node = tree_of("IF({进水} > 1, IF({出水} > 1, 1, 2), 3)")
    assert len(node["arms"]) == 1
    assert node["arms"][0]["then"]["t"] == "cases"


def test_the_ternary_renders_as_a_piecewise_function_too() -> None:
    """验证三元条件表达式渲染为分段分支节点。"""
    assert tree_of("1 if {进水} else 0")["t"] == "cases"


def test_the_renderer_is_never_capped_by_an_arm_count() -> None:
    """验证多分段条件渲染不截断分支数量。"""
    arms = ", ".join(
        f"{{进水}} > {index}, {index}" for index in range(MANY_ARMS)
    )
    node = tree_of(f"IFS({arms}, 0)")
    assert len(node["arms"]) == MANY_ARMS


def test_an_unflattenable_branch_reports_rather_than_spinning() -> None:
    """验证非分支节点传入分支渲染时抛出公式错误。"""
    parsed = parse_formula("{进水} + 1")
    builder = _Builder(parsed, LABELS, TABLES)
    with pytest.raises(FormulaError, match="摊不开"):
        builder._cases(parsed.tree.body)


def test_precedence_inserts_the_parentheses_the_maths_needs() -> None:
    """验证线性文本按运算符优先级补齐必要括号。"""
    assert text_of("({进水} + {出水}) * 2") == "(进水量 + 出水量) × 2"
    assert text_of("{进水} + {出水} * 2") == "进水量 + 出水量 × 2"


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("({进水} and {出水}) + 1", "(进水量 且 出水量) + 1"),
        ("(-{进水}) ** 2", "(−进水量)^2"),
        ("{进水} ** 2 * 3", "进水量^2 × 3"),
        ("(not {进水}) + 1", "(非 进水量) + 1"),
        ("({进水} > 1) == True", "(进水量 > 1) = 是"),
    ],
)
def test_every_node_kind_knows_when_it_needs_parentheses(
    source: str, expected: str
) -> None:
    """验证各类节点在低优先级上下文下正确添加括号。

    Args: source, expected。
    """
    assert text_of(source) == expected


def test_a_subtraction_on_the_right_keeps_its_grouping() -> None:
    """验证减法右侧子减法保留括号分组。"""
    assert text_of("{进水} - ({出水} - 1)") == "进水量 − (出水量 − 1)"


def test_a_branch_is_parenthesised_in_linear_text() -> None:
    """验证参与运算的分支表达式在线性文本中加括号。"""
    assert text_of("IF({进水} > 1, 1, 0) + 3").startswith("(若 ")


def test_the_worked_example_reads_as_one_line_of_chinese() -> None:
    """验证典型复合公式渲染为完整可读的中文单行文本。"""
    assert (
        text_of("IF(ISBLANK({进水}), 0, {出水} / {进水} * 100)")
        == "若 是否为空(进水量) 则 0，否则 出水量 ÷ 进水量 × 100"
    )


@pytest.mark.parametrize(
    "node",
    [
        {"t": "没这个类型"},
        {},
        {"t": "col"},
        {"t": "bin", "op": "+"},
        {"t": "cases", "arms": [{"t": "arm"}], "else": {"t": "num", "v": "1"}},
    ],
)
def test_an_unreadable_node_degrades_to_a_placeholder(
    node: dict[str, Any],
) -> None:
    """验证残缺或未知记号节点降级显示占位符。

    Args: node。
    """
    assert "?" in to_plain_text(node)


@pytest.mark.parametrize(
    ("left", "right"),
    [
        ("{a} * ({b} % {c})", "({a} * {b}) % {c}"),
        ("{a} // ({b} * {c})", "{a} // {b} * {c}"),
        ("{a} // ({b} // {c})", "({a} // {b}) // {c}"),
        ("{a} / ({b} * {c})", "{a} / {b} * {c}"),
        ("({a} + {b}) / {c}", "{a} + {b} / {c}"),
        ("{a} / ({b} / {c})", "({a} / {b}) / {c}"),
        ("{a} % ({b} / {c})", "({a} % {b}) / {c}"),
        ("({a} / {b}) ** 2", "{a} / {b} ** 2"),
    ],
)
def test_formulas_that_compute_differently_read_differently(
    left: str, right: str
) -> None:
    """验证运算优先级不同的公式渲染为不同文本。

    Args: left, right。
    """
    assert text_of(left) != text_of(right)


def test_floor_division_does_not_read_as_true_division() -> None:
    """验证整除运算不渲染为真除法符号。"""
    assert "÷" not in text_of("{a} // {b}")


def test_a_compound_denominator_is_bracketed_in_linear_text() -> None:
    """验证复合分母在线性文本中保留括号。"""
    assert text_of("{a} / ({b} * {c})") == "a ÷ (b × c)"


def test_a_complete_day_sum_reads_as_an_aggregate_with_its_step() -> None:
    """验证完整日累计聚合渲染为含步长的聚合节点。"""
    tree = tree_of("SUM_COMPLETE_OVER({进水}, 'today', 300)")
    assert tree["t"] == "agg"
    assert tree["sym"] == "Σ完整"
    assert "300" in tree["label"]
    assert "SUM_COMPLETE_OVER" not in text_of(
        "SUM_COMPLETE_OVER({进水}, 'today', 300)"
    )
