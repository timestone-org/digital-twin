"""验证意图层收窄闸门只缩小工具与技能集合的契约。"""

import pytest

from ai_assistant.apps.chat.services.intent import (
    GATES,
    Allowed,
    Gate,
    PermissionGate,
    TurnContext,
    narrow_all,
    specs_for,
)

# 覆盖真实技能声明的全量测试权限码
ALL_CODES = frozenset({"dashboard:edit", "collect:view", "dataset:manage"})


def _context(codes: frozenset[str] | None) -> TurnContext:
    """构造指定权限集合的回合上下文。

    Args: codes。
    """
    return TurnContext(
        surface_kind="dashboard-editor", client_tools=None, codes=codes
    )


def _everything() -> Allowed:
    """构造包含全量测试工具与技能的初始允许集合。"""
    return Allowed(
        tools=frozenset({"a", "b"}),
        skills=frozenset(
            {
                "dashboard-binding",
                "dashboard-compose",
                "dashboard-interact",
                "dashboard-review",
            }
        ),
    )


@pytest.mark.parametrize("gate", GATES, ids=lambda one: one.name)
@pytest.mark.parametrize("codes", [None, frozenset(), ALL_CODES])
def test_a_gate_only_ever_shrinks(
    gate: Gate, codes: frozenset[str] | None
) -> None:
    """验证任意闸门输出的工具与技能集合均为输入子集。

    Args: gate, codes。
    """
    start = _everything()
    got = gate.narrow(_context(codes), start)
    assert got.tools <= start.tools
    assert got.skills <= start.skills


def test_no_codes_given_means_no_narrowing_at_all() -> None:
    """验证未提供权限集合时保持允许集合不变。"""
    start = _everything()
    assert narrow_all(_context(None), start) == start


def test_an_empty_code_set_drops_the_skills_that_need_codes() -> None:
    """验证空权限集合会过滤掉所有需要权限的技能。"""
    got = narrow_all(_context(frozenset()), _everything())
    assert got.skills == frozenset()


def test_holding_every_code_keeps_every_skill() -> None:
    """验证持有全部权限码时保留全部技能。"""
    start = _everything()
    assert narrow_all(_context(ALL_CODES), start).skills == start.skills


def test_a_partial_code_set_keeps_only_what_it_covers() -> None:
    """验证部分权限集合仅保留满足条件的技能。"""
    got = PermissionGate().narrow(
        _context(frozenset({"dashboard:edit"})), _everything()
    )
    assert "dashboard-binding" not in got.skills
    assert "dashboard-compose" in got.skills


def test_an_unknown_skill_name_is_let_through() -> None:
    """验证未知技能名在收窄时保持放行。"""
    got = PermissionGate().narrow(
        _context(frozenset()),
        Allowed(tools=frozenset(), skills=frozenset({"no-such-skill"})),
    )
    assert got.skills == frozenset({"no-such-skill"})


def test_dropping_a_skill_also_drops_the_tools_only_it_declared() -> None:
    """验证移除技能时同步移除仅由该技能提供的工具。"""
    with_codes = {one.name for one in specs_for("dataset-table", [], ALL_CODES)}
    without = {one.name for one in specs_for("dataset-table", [], frozenset())}
    assert "formula.validate" in with_codes
    assert "formula.validate" not in without


def test_report_tools_require_report_manage() -> None:
    """验证报表工具要求具备报表管理权限码。"""
    with_code = {
        one.name
        for one in specs_for(
            "report-editor", ["report.read_draft"], frozenset({"report:manage"})
        )
    }
    without = {
        one.name
        for one in specs_for(
            "report-editor", ["report.read_draft"], frozenset()
        )
    }
    assert "report.read_draft" in with_code
    assert "report.read_draft" not in without


def test_the_core_tools_survive_even_with_no_codes_at_all() -> None:
    """验证核心工具在空权限集合下仍被保留。"""
    names = {one.name for one in specs_for("dashboard-editor", [], frozenset())}
    assert {"skills.load", "plan.write"} <= names


def test_versioned_client_tools_require_an_explicit_page_report() -> None:
    """验证版本化客户端工具仅在显式上报时启用。"""
    versioned = {"twin.list_folders", "twin.list_entities", "twin.read_entity"}
    legacy = {one.name for one in specs_for("twin-editor", None, ALL_CODES)}
    modern = {
        one.name for one in specs_for("twin-editor", list(versioned), ALL_CODES)
    }
    assert versioned.isdisjoint(legacy)
    assert versioned <= modern
