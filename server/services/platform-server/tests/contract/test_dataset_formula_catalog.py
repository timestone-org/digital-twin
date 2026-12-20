"""验证公式目录、函数签名、实现表与标识符规则契约一致。"""

import re
from typing import get_args

import pytest

from platform_server.apps.dataset.formula import (
    ALL_FUNCS,
    CATEGORIES,
    EMPTY_LIBRARY,
    OPERATORS,
    PREDICT_FUNC,
    PREV_FUNC,
    RULES,
    SCALAR_FUNCS,
    WINDOW_FUNCS,
    WINDOW_UNITS,
    CatalogFunction,
    FormulaDeps,
    build_catalog,
    parse_formula,
    parse_window,
)
from platform_server.apps.dataset.formula.functions import (
    LAZY_IMPL,
    SCALAR_IMPL,
)
from platform_server.apps.dataset.formula.library import (
    FX_CODE_RE,
    FX_PARAM_KINDS,
)
from platform_server.apps.dataset.formula.notation import (
    _AGG_SYMBOLS,
    _FN_LABELS,
)
from platform_server.apps.dataset.formula.signatures import (
    FIXED_ARITY,
    all_function_names,
)
from platform_server.apps.dataset.formula.tokens import COLUMN_KEY_RE
from platform_server.apps.dataset.models import KEY_PATTERN
from platform_server.apps.dataset.schemas import (
    FormulaDepsOut,
    FormulaParamSpec,
)

CATALOG = build_catalog(EMPTY_LIBRARY)  # 内置公式目录快照
CATALOG_NAMES = {item.doc.name for item in CATALOG.functions}  # 目录函数名集合
BUILTIN_COUNT = 61  # 内置函数预期总数
OWN_NOTATION_NODE = frozenset({"IF", "IFS", "SQRT", "POW"})  # 独立语法节点函数
# 列键规则一致性校验字符集
KEY_PROBES = "abz09中文_-+=/*|~!#$^&`? \t@{}[]().,:'\"" + "\\"


def test_the_two_implementation_tables_are_mutually_exclusive() -> None:
    """验证常规与惰性实现表函数名互斥。"""
    assert not set(SCALAR_IMPL) & set(LAZY_IMPL)


def test_the_implementations_cover_the_arity_table_exactly() -> None:
    """验证全部实现表并集与标量函数签名表一致。"""
    assert set(SCALAR_IMPL) | set(LAZY_IMPL) == set(SCALAR_FUNCS)


def test_the_branch_family_is_exactly_the_lazy_one() -> None:
    """验证惰性实现表仅包含分支与逻辑函数。"""
    assert set(LAZY_IMPL) == {"IF", "IFS", "AND", "OR"}


def test_the_catalog_lists_every_built_in_and_nothing_else() -> None:
    """验证公式目录精确覆盖全部内置函数。"""
    assert all_function_names() == CATALOG_NAMES


def test_the_six_families_do_not_overlap() -> None:
    """验证各函数族互不重叠且总数与预期一致。"""
    families = [
        set(SCALAR_FUNCS),
        set(WINDOW_FUNCS),
        set(ALL_FUNCS),
        {PREV_FUNC},
        {PREDICT_FUNC},
    ]
    total = sum(len(family) for family in families)
    assert len(set().union(*families)) == total == BUILTIN_COUNT


def test_the_catalog_carries_one_entry_per_built_in() -> None:
    """验证公式目录条目数等于内置函数总数。"""
    assert len(CATALOG.functions) == BUILTIN_COUNT


@pytest.mark.parametrize(
    "item", CATALOG.functions, ids=lambda item: item.doc.name
)
def test_the_arity_is_injected_rather_than_hand_written(
    item: CatalogFunction,
) -> None:
    """验证目录条目的参数个数上下界与签名表一致。Args: item。"""
    expected = SCALAR_FUNCS.get(item.doc.name) or FIXED_ARITY[item.doc.name]
    assert (item.min_args, item.max_args) == expected


def test_every_catalog_entry_lands_in_a_declared_category() -> None:
    """验证每个目录条目归属于已声明的分类。"""
    declared = {key for key, _ in CATEGORIES}
    assert {item.doc.category for item in CATALOG.functions} <= declared


def test_every_catalog_entry_names_itself_in_its_signature() -> None:
    """验证每个目录条目的签名以其函数名开头。"""
    assert all(
        item.doc.signature.startswith(item.doc.name)
        for item in CATALOG.functions
    )


@pytest.mark.parametrize(
    "example",
    sorted({item.doc.example for item in CATALOG.functions}),
)
def test_every_example_in_the_panel_actually_parses(example: str) -> None:
    """验证目录中的所有公式示例均可正常解析。Args: example。"""
    assert parse_formula(example).source == example


def test_every_advertised_window_literal_parses() -> None:
    """验证对外展示的全部时间窗口字面量均可解析。"""
    assert all(parse_window(literal) for literal, _ in WINDOW_UNITS)


def test_the_panel_ships_the_operator_and_rule_reference() -> None:
    """验证公式目录包含运算符与规则参考条目。"""
    assert len(OPERATORS) >= 1
    assert len(RULES) >= 1


def test_the_rules_carry_no_markdown_markers() -> None:
    """验证规则说明文本不含标记语言符号。"""
    assert not [rule for rule in RULES if "**" in rule or "`" in rule]


def test_the_library_list_is_empty_until_the_library_lands() -> None:
    """验证空公式库下目录返回空的库公式列表。"""
    assert CATALOG.library == ()


def test_the_notation_symbol_table_covers_every_aggregate() -> None:
    """验证符号映射表覆盖全部聚合函数。"""
    assert set(WINDOW_FUNCS) | set(ALL_FUNCS) <= set(_AGG_SYMBOLS)


def test_the_notation_label_table_covers_every_scalar_function() -> None:
    """验证名称映射表覆盖非独立节点的全部标量函数。"""
    assert set(SCALAR_FUNCS) - OWN_NOTATION_NODE <= set(_FN_LABELS)


def test_the_notation_tables_carry_nothing_that_is_not_a_function() -> None:
    """验证符号与名称映射表不包含未登记函数。"""
    assert set(_FN_LABELS) <= set(SCALAR_FUNCS)
    assert set(_AGG_SYMBOLS) <= set(WINDOW_FUNCS) | set(ALL_FUNCS)


@pytest.mark.parametrize("char", list(KEY_PROBES))
def test_the_engine_and_the_table_agree_on_what_a_column_key_may_hold(
    char: str,
) -> None:
    """验证公式引擎与数据表对列键允许字符的判定一致。Args: char。"""
    engine = COLUMN_KEY_RE.match(f"a{char}b") is not None
    table = re.compile(KEY_PATTERN).match(f"a{char}b") is not None
    assert engine == table


def test_the_persisted_dependency_shape_matches_the_contract_shape() -> None:
    """验证持久化依赖结构字段集与对外契约模型一致。"""
    assert set(FormulaDeps().to_json()) == set(FormulaDepsOut.model_fields)


def test_the_dependency_blob_round_trips_through_the_contract_model() -> None:
    """验证公式依赖对象经对外契约模型往返后保持不变。"""
    blob = parse_formula(
        "PREV({a}) + SUM_OVER({b}, '1h') + SUM_ALL({c}) + {src.d}"
    ).deps.to_json()
    assert FormulaDepsOut.model_validate(blob).model_dump() == blob


def test_the_parameter_kinds_the_api_offers_match_the_engine() -> None:
    """验证接口开放的参数类型集合与公式引擎一致。"""
    offered = get_args(FormulaParamSpec.model_fields["kind"].annotation)
    assert set(offered) == set(FX_PARAM_KINDS)


def test_the_library_call_prefix_is_banned_from_both_identifier_rules() -> None:
    """验证公式编码与列键规则均禁止包含库调用前缀符。"""
    assert FX_CODE_RE.match("a@b") is None
    assert COLUMN_KEY_RE.match("a@b") is None


def test_the_panel_texts_carry_no_markdown_markers() -> None:
    """验证公式目录展示文本不包含加粗标记符号。"""
    texts = [*RULES]
    for function in build_catalog(EMPTY_LIBRARY).functions:
        texts.extend((function.doc.description, function.doc.example))
    assert [text for text in texts if "**" in text] == []
