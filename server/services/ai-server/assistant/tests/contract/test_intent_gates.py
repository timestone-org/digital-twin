"""验证意图层按权限码与页面能力仅收窄可见工具集合的契约。"""

import pytest

from ai_assistant.apps.chat.services.intent import specs_for

# 覆盖真实技能声明的全量测试权限码
ALL_CODES = frozenset({"dashboard:edit", "collect:view", "dataset:manage"})


@pytest.mark.parametrize(
    "codes", [frozenset(), frozenset({"dashboard:edit"}), ALL_CODES]
)
def test_permission_filtering_only_ever_shrinks_the_tool_set(
    codes: frozenset[str],
) -> None:
    """验证传入权限集合时产出的工具集始终是未限制时的子集。

    Args: codes。
    """
    unrestricted = {
        one.name for one in specs_for("dashboard-editor", None, None)
    }
    narrowed = {one.name for one in specs_for("dashboard-editor", None, codes)}
    assert narrowed <= unrestricted


def test_holding_every_code_matches_unrestricted_dashboard_tools() -> None:
    """验证持有工作面技能全部权限码时保留全部对应工具。"""
    unrestricted = {
        one.name for one in specs_for("dashboard-editor", None, None)
    }
    with_all = {
        one.name for one in specs_for("dashboard-editor", None, ALL_CODES)
    }
    assert with_all == unrestricted


def test_a_partial_code_set_keeps_only_the_covered_skill_tools() -> None:
    """验证部分权限集合仅保留权限已覆盖技能声明的工具。"""
    partial = {
        one.name
        for one in specs_for(
            "dashboard-editor", None, frozenset({"dashboard:edit"})
        )
    }
    assert "dashboard.copy_bindings" not in partial
    assert "dashboard.validate" not in partial
    assert "dashboard.add_module" in partial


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
