"""验证内置预设库公式的合法性、默认值、计算结果与依赖等价性。"""

import pytest

from platform_server.apps.dataset.builtin_formulas import BUILTIN_FORMULAS
from platform_server.apps.dataset.formula import (
    PARAM_COLUMN,
    EvalContext,
    FormulaLibrary,
    FxEntry,
    evaluate,
    parse_formula,
    validate_entry,
)

PRESETS = FormulaLibrary.of(list(BUILTIN_FORMULAS))  # 内置公式库实例


def compute(source: str, **values: object) -> object:
    """在预设公式库下求值公式。Args: source, values。"""
    parsed = parse_formula(source, library=PRESETS)
    return evaluate(parsed, EvalContext(values=dict(values)))


@pytest.mark.parametrize(
    "entry", list(BUILTIN_FORMULAS), ids=[e.code for e in BUILTIN_FORMULAS]
)
def test_every_preset_validates(entry: FxEntry) -> None:
    """验证每个内置预设公式条目均通过校验。Args: entry。"""
    assert validate_entry(entry, PRESETS) is None


def test_preset_codes_are_unique() -> None:
    """验证所有内置预设公式编码唯一。"""
    codes = [entry.code for entry in BUILTIN_FORMULAS]
    assert len(codes) == len(set(codes))


def test_every_value_parameter_declares_a_default() -> None:
    """验证非列参数均声明了默认值。"""
    blank = [
        f"{entry.code}.{param.name}"
        for entry in BUILTIN_FORMULAS
        for param in entry.params
        if param.kind != PARAM_COLUMN and param.default is None
    ]
    assert blank == []


def test_a_share_preset_computes_the_share_not_the_text_substitution() -> None:
    """验证占比预设按表达式求值而非文本拼接计算。"""
    assert compute("@占比({a}, 1 + 3)", a=1) == 25.0


def test_the_safe_division_falls_back_on_a_blank_denominator() -> None:
    """验证安全除预设在空分母与零分母时返回兜底值。"""
    assert compute("@安全除(90, {分母}, 0)", 分母=None) == 0
    assert compute("@安全除(90, {分母}, 0)", 分母=0) == 0
    assert compute("@安全除(90, {分母}, 0)", 分母=3) == 30.0


def test_the_coal_equivalent_presets_keep_their_coefficients() -> None:
    """验证折标煤预设保留既定折算系数。"""
    assert compute("@电力折标煤({电量})", 电量=1000) == pytest.approx(122.9)
    assert compute("@天然气折标煤({气量})", 气量=100) == pytest.approx(133.0)


def test_a_preset_call_lands_the_same_dependencies_as_typing_it_inline() -> (
    None
):
    """验证预设调用与等效内联公式产生一致的依赖集合。"""
    expanded = parse_formula("@环比增长率({产量})", library=PRESETS)
    inline = parse_formula("({产量} - PREV({产量}, 1)) / PREV({产量}, 1) * 100")
    assert expanded.deps.to_json() == inline.deps.to_json()
