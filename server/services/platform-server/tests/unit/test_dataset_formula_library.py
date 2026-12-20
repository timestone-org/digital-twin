"""验证库公式调用展开、形参校验、嵌套限制与依赖归并契约。"""

import pytest

from platform_server.apps.dataset.formula import (
    EMPTY_LIBRARY,
    EvalContext,
    FormulaError,
    FormulaLibrary,
    FxEntry,
    FxParam,
    evaluate,
    parse_formula,
)
from platform_server.apps.dataset.formula.library import (
    MAX_FX_DEPTH,
    PARAM_VALUE,
)

SHARE = FxEntry(  # 示例占比公式条目
    code="占比",
    name="占比",
    expression="{部分} / {整体} * 100",
    params=(FxParam(name="部分"), FxParam(name="整体")),
)


def library(*entries: FxEntry) -> FormulaLibrary:
    """根据公式条目构造公式库快照。

    Args: entries。
    """
    return FormulaLibrary.of(list(entries))


def compute(source: str, snapshot: FormulaLibrary, **values: object) -> object:
    """在指定公式库快照下计算公式结果。

    Args: source, snapshot, values。
    """
    parsed = parse_formula(source, library=snapshot)
    return evaluate(parsed, EvalContext(values=dict(values)))


def test_the_library_is_empty_until_it_is_populated() -> None:
    """验证空公式库快照布尔值为假且无启用条目。"""
    assert bool(EMPTY_LIBRARY) is False
    assert EMPTY_LIBRARY.enabled_entries() == []


def test_calling_into_an_empty_library_says_so() -> None:
    """验证在空公式库下调用库公式时明确提示库为空。"""
    with pytest.raises(FormulaError, match="公式库当前是空的"):
        parse_formula("@占比({a}, {b})")


def test_an_unknown_code_lists_what_is_available() -> None:
    """验证调用未知库公式时报错并列出可用标识。"""
    with pytest.raises(FormulaError, match="可用：占比"):
        parse_formula("@没有({a})", library=library(SHARE))


def test_a_disabled_entry_says_disabled_rather_than_missing() -> None:
    """验证调用已停用库公式时明确提示已停用。"""
    snapshot = library(
        FxEntry(code="停", name="停", expression="1", is_enabled=False)
    )
    with pytest.raises(FormulaError, match="已停用"):
        parse_formula("@停()", library=snapshot)


def test_a_disabled_entry_is_still_in_the_snapshot() -> None:
    """验证已停用条目保留在快照中但不出现在启用列表。"""
    snapshot = library(
        FxEntry(code="停", name="停", expression="1", is_enabled=False)
    )
    assert snapshot.get("停") is not None
    assert snapshot.enabled_entries() == []


def test_an_expansion_yields_the_same_dependencies_as_typing_it_inline() -> (
    None
):
    """验证库公式展开后产生的依赖与内联编写一致。"""
    expanded = parse_formula("@占比({能耗}, {产量})", library=library(SHARE))
    inline = parse_formula("{能耗} / {产量} * 100")
    assert expanded.deps.to_json() == inline.deps.to_json()


def test_the_expanded_call_computes_what_the_body_says() -> None:
    """验证展开后的库公式按定义计算结果。"""
    assert compute("@占比({a}, {b})", library(SHARE), a=1, b=4) == 25.0


def test_substitution_splices_a_subtree_rather_than_text() -> None:
    """验证形参替换保持实参表达式的运算优先级。"""
    entry = FxEntry(
        code="占比",
        name="占比",
        expression="{部分} / {整体} * 100",
        params=(
            FxParam(name="部分", kind=PARAM_VALUE),
            FxParam(name="整体", kind=PARAM_VALUE),
        ),
    )
    assert compute("@占比(1, 1 + 3)", library(entry)) == 25.0


def test_a_parameter_used_twice_gets_two_independent_copies() -> None:
    """验证同一形参在公式体中多次引用时均正确展开计算。"""
    entry = FxEntry(
        code="平方",
        name="平方",
        expression="{x} * {x}",
        params=(FxParam(name="x"),),
    )
    assert compute("@平方({a})", library(entry), a=3) == 9.0


def test_the_signature_shows_up_in_the_arity_error() -> None:
    """验证参数个数错误时报错信息包含函数签名。"""
    with pytest.raises(FormulaError, match=r"@占比\(部分, 整体\) 需要 2 个"):
        parse_formula("@占比({a})", library=library(SHARE))


def test_a_column_parameter_refuses_an_expression() -> None:
    """验证列形参传入复杂表达式时被拒绝。"""
    with pytest.raises(FormulaError, match="必须是列引用"):
        parse_formula("@占比({a} + 1, {b})", library=library(SHARE))


def test_a_value_parameter_accepts_an_expression() -> None:
    """验证值形参可接受一般表达式实参。"""
    entry = FxEntry(
        code="加",
        name="加",
        expression="{x} + 1",
        params=(FxParam(name="x", kind=PARAM_VALUE),),
    )
    assert compute("@加(2 * 3)", library(entry)) == 7.0


def test_keyword_arguments_are_refused_at_a_library_call_too() -> None:
    """验证库公式调用拒绝关键字参数。"""
    entry = FxEntry(code="零", name="零", expression="0")
    with pytest.raises(FormulaError, match="关键字参数"):
        parse_formula("@零(x=1)", library=library(entry))


def test_a_zero_parameter_call_still_needs_its_parentheses() -> None:
    """验证无参库公式调用使用空括号正常求值。"""
    entry = FxEntry(code="零", name="零", expression="0")
    assert compute("@零() + 1", library(entry)) == 1.0


def test_nesting_composes() -> None:
    """验证库公式之间可正常嵌套调用并求值。"""
    inner = FxEntry(
        code="翻倍", name="翻倍", expression="{x} * 2", params=(FxParam("x"),)
    )
    outer = FxEntry(
        code="四倍",
        name="四倍",
        expression="@翻倍({x}) * 2",
        params=(FxParam("x"),),
    )
    assert compute("@四倍({a})", library(inner, outer), a=3) == 12.0


def test_a_nested_call_in_argument_position_is_not_a_cycle() -> None:
    """验证在实参位置嵌套调用同一库公式不视为循环引用。"""
    entry = FxEntry(
        code="加一",
        name="加一",
        expression="{x} + 1",
        params=(FxParam(name="x", kind=PARAM_VALUE),),
    )
    assert compute("@加一(@加一(1))", library(entry)) == 3.0


def test_library_formulas_calling_each_other_in_a_ring_are_rejected() -> None:
    """验证库公式互相调用成环时被拒绝并报出调用链。"""
    first = FxEntry(code="甲", name="甲", expression="@乙()")
    second = FxEntry(code="乙", name="乙", expression="@甲()")
    with pytest.raises(FormulaError, match="互相调用成环：甲 → 乙 → 甲"):
        parse_formula("@甲()", library=library(first, second))


def test_nesting_deeper_than_the_cap_is_rejected() -> None:
    """验证库公式嵌套深度超过上限时被拒绝。"""
    depth = MAX_FX_DEPTH + 2
    entries = [
        FxEntry(
            code=f"层{index}",
            name=f"层{index}",
            expression=f"@层{index + 1}()" if index < depth else "1",
        )
        for index in range(depth + 1)
    ]
    with pytest.raises(FormulaError, match="嵌套超过"):
        parse_formula("@层0()", library=library(*entries))


def test_a_body_that_will_not_parse_names_the_library_formula() -> None:
    """验证库公式体存在语法错误时报错并指明公式标识。"""
    entry = FxEntry(code="坏", name="坏", expression="1 +")
    with pytest.raises(FormulaError, match="库公式 '坏' 有误"):
        parse_formula("@坏()", library=library(entry))


def test_the_codes_that_were_touched_are_reported_for_reverse_lookup() -> None:
    """验证解析结果记录展开过程中用到的全部库公式标识。"""
    inner = FxEntry(code="翻倍", name="翻倍", expression="2 * 2")
    outer = FxEntry(code="四倍", name="四倍", expression="@翻倍() * 2")
    parsed = parse_formula("@四倍()", library=library(inner, outer))
    assert parsed.used_fx == frozenset({"四倍", "翻倍"})


def test_a_body_may_reference_another_table_absolutely() -> None:
    """验证库公式体中的绝对跨表引用正常记录到依赖中。"""
    entry = FxEntry(code="基准", name="基准", expression="{src.基准} * 2")
    parsed = parse_formula("@基准()", library=library(entry))
    assert parsed.deps.external_table_codes == {"src"}


def test_a_body_reusing_a_reference_the_caller_already_made_shares_it() -> None:
    """验证库公式体与调用方重复的跨表引用共享同一占位符。"""
    entry = FxEntry(code="基准", name="基准", expression="{src.基准} * 2")
    parsed = parse_formula("{src.基准} + @基准()", library=library(entry))
    assert len(parsed.external_placeholders) == 1


def test_an_entry_reports_its_arity_and_signature() -> None:
    """验证公式条目正确返回参数个数与签名文本。"""
    assert SHARE.arity == 2
    assert SHARE.signature() == "@占比(部分, 整体)"


def test_a_parameter_shows_its_label_when_it_has_one() -> None:
    """验证形参显示名优先取标签否则回退为形参名。"""
    assert FxParam(name="x", label="分子").display == "分子"
    assert FxParam(name="x").display == "x"
