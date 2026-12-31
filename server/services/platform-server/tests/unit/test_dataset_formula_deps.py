"""验证公式依赖图构建、整表试编译顺序与循环引用检测契约。

见 docs/DATASET_DESIGN.md §5.8。
"""

import pytest

from platform_server.apps.dataset.formula import (
    ColumnFormula,
    ComputePlan,
    FormulaError,
    build_plan,
    parse_formula,
    topo_order,
)
from platform_server.apps.dataset.models import DatasetColumn
from platform_server.apps.dataset.services.formula_cycles import check_no_cycle

KNOWN = {"甲", "乙", "丙", "录入"}  # 预置可用列名集合


def plan_of(
    *columns: tuple[str, str], tables: frozenset[str] = frozenset()
) -> ComputePlan:
    """根据列定义与已知外部表编译计算计划。

    Args: columns, tables。
    """
    entries = [
        ColumnFormula(key=key, name=key, formula=formula)
        for key, formula in columns
    ]
    keys = KNOWN | {key for key, _ in columns}
    return build_plan(entries, keys, known_tables=tables)


def test_a_hand_rolled_plan_is_refused() -> None:
    """验证直接绕过 build_plan 构造计算计划会被拒绝。"""
    with pytest.raises(TypeError, match="build_plan"):
        ComputePlan(object())


def test_an_empty_table_compiles_to_an_empty_plan() -> None:
    """验证空表编译生成空计算计划。"""
    assert plan_of().is_empty is True


def test_dependencies_are_evaluated_before_the_columns_that_read_them() -> None:
    """验证被依赖列排在依赖它的列之前求值。"""
    plan = plan_of(("丙", "{乙} + 1"), ("乙", "{甲} + 1"))
    assert plan.order == ["乙", "丙"]


def test_the_order_is_reproducible_across_runs() -> None:
    """验证无依赖关系列的求值顺序确定且可复现。"""
    first = plan_of(("乙", "1"), ("甲", "2"), ("丙", "3")).order
    second = plan_of(("丙", "3"), ("甲", "2"), ("乙", "1")).order
    assert first == second == ["丙", "乙", "甲"]


def test_a_plan_with_only_invalid_columns_still_has_diagnostics() -> None:
    """验证全部列均无效时计算计划仍保留失败诊断且不为空。"""
    plan = plan_of(("甲", "{不存在}"), ("乙", "{missing.读数}"))

    assert not plan.order
    assert set(plan.failures) == {"甲", "乙"}
    assert not plan.is_empty


def test_a_self_reference_is_a_cycle() -> None:
    """验证同行自引用被判定为循环引用。"""
    with pytest.raises(FormulaError, match="循环引用：甲"):
        plan_of(("甲", "{甲} + 1"))


def test_two_columns_reading_each_other_are_a_cycle() -> None:
    """验证两列同行互相引用被判定为循环引用。"""
    with pytest.raises(FormulaError, match=r"循环引用：乙、甲$"):
        plan_of(("甲", "{乙} + 1"), ("乙", "{甲} + 1"))


def test_a_column_downstream_of_a_cycle_is_not_named_as_part_of_it() -> None:
    """验证循环引用报错不包含环下游的非环列。"""
    with pytest.raises(FormulaError, match=r"循环引用：乙、甲$"):
        plan_of(("甲", "{乙} + 1"), ("乙", "{甲} + 1"), ("丙", "{甲} * 2"))


def test_a_window_pointing_at_another_formula_column_is_an_edge() -> None:
    """验证本表窗口引用其他公式列时会建立依赖边。"""
    plan = plan_of(("甲", "SUM_OVER({乙}, '1h')"), ("乙", "1"))
    assert plan.order == ["乙", "甲"]


def test_two_columns_windowing_each_other_are_a_cycle() -> None:
    """验证两列通过本表窗口互相引用时判定为循环引用。"""
    with pytest.raises(FormulaError, match="循环引用"):
        plan_of(("甲", "SUM_OVER({乙}, '1h')"), ("乙", "SUM_OVER({甲}, '1h')"))


def test_a_window_over_its_own_column_is_not_a_cycle() -> None:
    """验证本表窗口引用自身列不构成循环引用。"""
    assert plan_of(("甲", "SUM_OVER({甲}, '1y') + 1")).order == ["甲"]


def test_a_window_over_an_input_column_draws_no_edge() -> None:
    """验证窗口引用非公式输入列不建立依赖边。"""
    assert plan_of(("甲", "SUM_OVER({录入}, '1h')")).order == ["甲"]


def test_two_columns_reading_each_other_s_earlier_rows_are_legal() -> None:
    """验证两列通过 PREV 互相引用历史行不构成循环引用。"""
    plan = plan_of(("甲", "PREV({乙})"), ("乙", "PREV({甲})"))
    assert sorted(plan.order) == ["乙", "甲"]


def test_a_whole_aggregate_pointing_at_another_formula_column_is_an_edge() -> (
    None
):
    """验证整列聚合引用其他公式列时建立依赖边。"""
    plan = plan_of(("乙", "SUM_ALL({甲})"), ("甲", "1"))
    assert plan.order == ["甲", "乙"]


def test_two_columns_aggregating_each_other_with_whole_are_a_cycle() -> None:
    """验证两列通过整列聚合互相引用时判定为循环引用。"""
    with pytest.raises(FormulaError, match=r"循环引用：乙、甲$"):
        plan_of(("甲", "SUM_ALL({乙})"), ("乙", "SUM_ALL({甲})"))


def test_a_whole_aggregate_over_its_own_column_is_a_cycle() -> None:
    """验证整列聚合引用自身列被判定为循环引用。"""
    with pytest.raises(FormulaError, match="循环引用：甲"):
        plan_of(("甲", "SUM_ALL({甲}) + 1"))


def test_a_mixed_same_row_and_whole_ring_is_a_cycle() -> None:
    """验证同行引用与整列聚合混合形成的环被判定为循环引用。"""
    with pytest.raises(FormulaError, match=r"循环引用：乙、甲$"):
        plan_of(("甲", "{乙} + 1"), ("乙", "SUM_ALL({甲})"))


def test_a_cross_table_whole_draws_no_edge_even_on_a_name_collision() -> None:
    """验证跨表整列聚合即使列名相同也不建立本表依赖边。"""
    plan = plan_of(("甲", "SUM_ALL({src.甲})"), tables=frozenset({"src"}))
    assert plan.order == ["甲"]


def test_interactive_cycle_check_catches_whole_aggregate_cycles() -> None:
    """验证交互式循环检测可识别整列聚合环并忽略跨表与畸形依赖。"""
    stored = DatasetColumn(
        key="乙",
        name="乙",
        data_type="number",
        source="formula",
        agg="avg",
        order_index=0,
        is_required=False,
        formula="SUM_ALL({甲})",
        formula_deps=parse_formula("SUM_ALL({甲})").deps.to_json(),
    )
    candidate_deps = parse_formula("SUM_ALL({乙})").deps
    with pytest.raises(FormulaError, match="循环引用"):
        check_no_cycle([stored], key="甲", deps=candidate_deps)

    self_deps = parse_formula("SUM_ALL({甲})").deps
    with pytest.raises(FormulaError, match="循环引用：甲"):
        check_no_cycle([], key="甲", deps=self_deps)

    cross_table_deps = parse_formula("SUM_ALL({src.甲})").deps
    assert check_no_cycle([stored], key="甲", deps=cross_table_deps) is None

    malformed = DatasetColumn(
        key="丙",
        name="丙",
        data_type="number",
        source="formula",
        agg="avg",
        order_index=1,
        is_required=False,
        formula_deps={"whole": "bad"},
    )
    assert (
        check_no_cycle([malformed], key="甲", deps=parse_formula("1").deps)
        is None
    )


def test_a_cross_table_window_draws_no_edge_even_on_a_name_collision() -> None:
    """验证跨表窗口引用即使列名相同也不建立本表依赖边。"""
    plan = plan_of(
        ("甲", "SUM_OVER({src.甲}, '1h')"), tables=frozenset({"src"})
    )
    assert plan.order == ["甲"]


def test_a_broken_column_is_reported_without_failing_the_whole_table() -> None:
    """验证单列编译失败时仅记录该列诊断而不中断整表编译。"""
    plan = plan_of(("甲", "{不存在} + 1"), ("乙", "{甲} + 1"))
    assert plan.order == ["乙"]
    assert "甲" in plan.failures
    assert "列「甲」的公式有误" in plan.failures["甲"]


def test_an_unknown_table_code_is_reported_against_that_column() -> None:
    """验证引用未知台账编码时在对应列记录错误诊断。"""
    plan = plan_of(("甲", "{nope.x} + 1"))
    assert "引用了不存在的台账：nope" in plan.failures["甲"]


def test_a_known_table_code_compiles() -> None:
    """验证引用已注册台账编码时正常通过编译。"""
    plan = plan_of(("甲", "{src.x} + 1"), tables=frozenset({"src"}))
    assert plan.failures == {}


def test_the_plan_gathers_every_reference_kind_for_the_fetch_phase() -> None:
    """验证计算计划汇总跨行、窗口、整列与跨表引用信息。"""
    plan = plan_of(
        ("甲", "PREV({乙}) + SUM_OVER({乙}, '1h') + SUM_ALL({乙}) + {src.x}"),
        tables=frozenset({"src"}),
    )
    assert len(plan.prev_refs) == 1
    assert len(plan.window_refs) == 1
    assert len(plan.whole_refs) == 1
    assert len(plan.external_refs) == 1
    assert plan.external_table_codes == {"src"}


def test_a_table_with_no_history_reference_needs_no_history() -> None:
    """验证无历史引用的计算计划不标记需要历史数据。"""
    assert plan_of(("甲", "{乙} + 1")).needs_history is False


def test_any_history_reference_makes_the_table_need_history() -> None:
    """验证存在历史引用时计算计划标记需要历史数据。"""
    assert plan_of(("甲", "PREV({乙})")).needs_history is True


def test_only_a_local_whole_column_aggregate_widens_to_the_whole_table() -> (
    None
):
    """验证仅本表整列聚合标记需要整表统计。"""
    assert plan_of(("甲", "SUM_ALL({乙})")).needs_whole is True
    assert (
        plan_of(
            ("甲", "SUM_ALL({src.x})"), tables=frozenset({"src"})
        ).needs_whole
        is False
    )


def test_an_edge_pointing_outside_the_formula_columns_is_not_an_edge() -> None:
    """验证指向公式列集合外部的依赖边会被忽略。"""
    assert topo_order({"甲": {"录入"}}, {"甲"}) == ["甲"]


def test_the_cycle_message_names_every_column_on_the_cycle() -> None:
    """验证循环引用报错按固定顺序输出环上的全部列名。"""
    with pytest.raises(FormulaError, match="丙、乙、甲"):
        topo_order(
            {"甲": {"乙"}, "乙": {"丙"}, "丙": {"甲"}}, {"甲", "乙", "丙"}
        )
