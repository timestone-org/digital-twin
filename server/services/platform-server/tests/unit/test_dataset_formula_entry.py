"""验证公式库条目校验、样例调用生成与草稿快照合并契约。"""

import pytest

from platform_server.apps.dataset.formula import (
    PARAM_VALUE,
    FormulaError,
    FormulaLibrary,
    FxEntry,
    FxParam,
    merged_library,
    sample_call,
    validate_entry,
)

SHARE = FxEntry(  # 示例占比公式条目
    code="占比",
    name="占比",
    expression="{部分} / {整体} * 100",
    params=(
        FxParam(name="部分"),
        FxParam(name="整体", kind=PARAM_VALUE, default=1),
    ),
)


def library(*entries: FxEntry) -> FormulaLibrary:
    """根据公式条目列表构建公式库快照。

    Args: entries。
    """
    return FormulaLibrary.of(list(entries))


def test_a_sound_entry_passes() -> None:
    """验证合法公式条目通过校验。"""
    assert validate_entry(SHARE) is None


def test_a_column_parameter_becomes_a_reference_in_the_sample_call() -> None:
    """验证列形参在样例调用中渲染为列引用。"""
    assert sample_call(SHARE) == "@占比({部分}, 1)"


def test_a_value_parameter_contributes_its_own_default() -> None:
    """验证值形参在样例调用中使用自身默认值。"""
    entry = FxEntry(
        code="滑动均值",
        name="滑动均值",
        expression="AVG_OVER({值}, {窗口})",
        params=(
            FxParam(name="值"),
            FxParam(name="窗口", kind=PARAM_VALUE, default="24h"),
        ),
    )
    assert sample_call(entry) == "@滑动均值({值}, '24h')"


def test_a_value_parameter_without_a_default_falls_back_to_one() -> None:
    """验证无默认值的值形参在样例调用中回退为 1。"""
    entry = FxEntry(
        code="加",
        name="加",
        expression="{x} + 1",
        params=(FxParam(name="x", kind=PARAM_VALUE),),
    )
    assert sample_call(entry) == "@加(1)"


def test_an_illegal_code_is_refused() -> None:
    """验证非法公式标识被校验拒绝。"""
    entry = FxEntry(code="占 比", name="占比", expression="1")
    with pytest.raises(FormulaError, match="公式标识"):
        validate_entry(entry)


def test_a_blank_name_is_refused() -> None:
    """验证空白公式名称被校验拒绝。"""
    entry = FxEntry(code="零", name="   ", expression="0")
    with pytest.raises(FormulaError, match="名称不能为空"):
        validate_entry(entry)


def test_a_blank_body_is_refused() -> None:
    """验证空白公式体被校验拒绝。"""
    entry = FxEntry(code="零", name="零", expression="   ")
    with pytest.raises(FormulaError, match="公式体不能为空"):
        validate_entry(entry)


def test_an_illegal_parameter_name_is_refused() -> None:
    """验证非法形参名被校验拒绝。"""
    entry = FxEntry(
        code="加", name="加", expression="{a b} + 1", params=(FxParam("a b"),)
    )
    with pytest.raises(FormulaError, match="形参名"):
        validate_entry(entry)


def test_an_unknown_parameter_kind_is_refused() -> None:
    """验证未知形参种类被校验拒绝。"""
    entry = FxEntry(
        code="加",
        name="加",
        expression="{x} + 1",
        params=(FxParam(name="x", kind="表达式"),),
    )
    with pytest.raises(FormulaError, match="种类"):
        validate_entry(entry)


def test_two_parameters_may_not_share_a_name() -> None:
    """验证重复形参名被校验拒绝。"""
    entry = FxEntry(
        code="加",
        name="加",
        expression="{x} + {x}",
        params=(FxParam("x"), FxParam("x")),
    )
    with pytest.raises(FormulaError, match="形参名重复"):
        validate_entry(entry)


def test_a_body_may_not_hard_code_a_ledger_column() -> None:
    """验证公式体引用未声明形参的本表列时被拒绝。"""
    entry = FxEntry(code="产能", name="产能", expression="{产量} * 2")
    with pytest.raises(FormulaError, match="未声明的形参：产量"):
        validate_entry(entry)


def test_a_body_may_still_reference_another_table_absolutely() -> None:
    """验证公式体允许使用绝对跨表引用。"""
    entry = FxEntry(code="基准", name="基准", expression="{src.基准} * 2")
    assert validate_entry(entry) is None


def test_a_parameter_nobody_uses_is_refused() -> None:
    """验证未被公式体引用的形参被校验拒绝。"""
    entry = FxEntry(
        code="加",
        name="加",
        expression="{x} + 1",
        params=(FxParam("x"), FxParam("y")),
    )
    with pytest.raises(FormulaError, match="没被用到"):
        validate_entry(entry)


def test_a_value_parameter_in_a_literal_only_slot_needs_a_default() -> None:
    """验证字面量位置的值形参缺少默认值时提示补齐默认值。"""
    entry = FxEntry(
        code="滑动均值",
        name="滑动均值",
        expression="AVG_OVER({值}, {窗口})",
        params=(
            FxParam(name="值"),
            FxParam(name="窗口", kind=PARAM_VALUE, label="时间窗"),
        ),
    )
    with pytest.raises(FormulaError, match="时间窗 还没有默认值") as caught:
        validate_entry(entry)
    assert "时间窗必须是字符串字面量" in str(caught.value)
    assert "默认值就是它在体里那个位置的唯一声明" in str(caught.value)


def test_the_same_slot_passes_once_the_default_is_filled_in() -> None:
    """验证字面量位置的值形参补齐默认值后通过校验。"""
    entry = FxEntry(
        code="滑动均值",
        name="滑动均值",
        expression="AVG_OVER({值}, {窗口})",
        params=(
            FxParam(name="值"),
            FxParam(name="窗口", kind=PARAM_VALUE, default="24h"),
        ),
    )
    assert validate_entry(entry) is None


def test_an_unrelated_error_does_not_get_the_default_hint() -> None:
    """验证非默认值缺失的语法错误不附带默认值提示。"""
    entry = FxEntry(
        code="坏",
        name="坏",
        expression="{x} +",
        params=(FxParam(name="x", kind=PARAM_VALUE),),
    )
    with pytest.raises(FormulaError, match="语法错误") as caught:
        validate_entry(entry)
    assert "默认值" not in str(caught.value)


def test_a_draft_that_would_close_a_ring_is_refused() -> None:
    """验证导致库公式互相调用成环的草稿被拒绝。"""
    existing = FxEntry(code="甲", name="甲", expression="@乙() + 1")
    draft = FxEntry(code="乙", name="乙", expression="@甲() + 1")
    with pytest.raises(FormulaError, match="互相调用成环"):
        validate_entry(draft, library(existing, draft))


def test_nesting_into_another_library_formula_is_fine() -> None:
    """验证库公式嵌套调用其他库公式可通过校验。"""
    inner = FxEntry(code="翻倍", name="翻倍", expression="2 * 2")
    draft = FxEntry(code="四倍", name="四倍", expression="@翻倍() * 2")
    assert validate_entry(draft, library(inner)) is None


def test_calling_a_formula_that_is_not_in_the_library_is_refused() -> None:
    """验证调用不存在的库公式时报错提示缺失条目。"""
    draft = FxEntry(code="四倍", name="四倍", expression="@翻倍() * 2")
    with pytest.raises(FormulaError, match="公式库里没有 '翻倍'"):
        validate_entry(draft)


def test_the_draft_replaces_the_stored_version_during_validation() -> None:
    """验证合并快照时草稿条目覆盖已有同名版本。"""
    stored = FxEntry(code="占比", name="占比", expression="1")
    merged = merged_library(SHARE, library(stored))
    assert merged.get("占比") == SHARE


def test_merging_an_unchanged_entry_hands_back_the_same_snapshot() -> None:
    """验证合并未变更条目时复用原快照对象。"""
    snapshot = library(SHARE)
    assert merged_library(SHARE, snapshot) is snapshot


def test_braces_inside_a_text_literal_are_not_parameter_references() -> None:
    """验证文本字面量内的花括号不视为形参引用。"""
    entry = FxEntry(
        code="标记",
        name="标记",
        expression='IF({a} > 0, "{ok}", "")',
        params=(FxParam(name="a"),),
    )
    assert validate_entry(entry) is None


def test_a_parameter_used_only_inside_a_text_literal_counts_as_unused() -> None:
    """验证仅出现在文本字面量内的形参仍判为未使用。"""
    entry = FxEntry(
        code="标记",
        name="标记",
        expression='IF({a} > 0, "{b}", "")',
        params=(FxParam(name="a"), FxParam(name="b")),
    )
    with pytest.raises(FormulaError, match="没被用到"):
        validate_entry(entry)
