"""验证不同工作面与客户端能力上报下的工具下发过滤契约。"""

import pytest

from ai_assistant.apps.chat.enums import SURFACE_KINDS
from ai_assistant.apps.chat.services.intent.select import (
    CORE_SERVER_TOOLS,
    CROSS_MODULE_READ_TOOLS,
    specs_for,
)
from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS

ASK = "user.ask"  # 内建提问工具名


def _names(surface: str, client_tools: list[str] | None) -> set[str]:
    """返回指定工作面与上报能力下可见的工具名集合。

    Args: surface, client_tools。
    """
    return {spec.name for spec in specs_for(surface, client_tools)}


def test_core_tools_are_present_on_every_surface() -> None:
    """验证核心服务端工具在各工作面均可见。"""
    for surface in ("dashboard-editor", "dataset-table", "collect-source"):
        names = _names(surface, [])
        assert set(CORE_SERVER_TOOLS) <= names


def test_dataset_tools_do_not_leak_onto_the_dashboard_surface() -> None:
    """验证数据集专用工具不会出现在大屏编辑工作面。"""
    names = _names("dashboard-editor", None)
    assert "formula.validate" not in names
    assert "dataset.propose_formula" not in names


def test_interaction_tools_do_not_leak_onto_the_twin_surfaces() -> None:
    """验证大屏联动与页面外观工具不会出现在孪生工作面。"""
    for surface in ("twin-editor", "twin2d-editor"):
        names = _names(surface, None)
        assert "dashboard.write_interaction" not in names
        assert "dashboard.set_page_style" not in names


def test_client_tools_follow_the_pages_own_report() -> None:
    """验证客户端工具严格按页面上报列表下发。"""
    names = _names("dashboard-editor", ["dashboard.read_canvas"])
    assert "dashboard.read_canvas" in names
    assert "dashboard.write_binding" not in names


@pytest.mark.parametrize(
    ("surface", "name"),
    [
        ("dashboard-editor", "dashboard.list_nodes"),
        ("report-editor", "report.read_content"),
        ("report-editor", "report.replace_text"),
    ],
)
def test_new_client_capabilities_require_an_explicit_page_report(
    surface: str, name: str
) -> None:
    """验证新增客户端工具必须由页面显式上报后才下发。

    Args: surface, name。
    """
    assert name not in _names(surface, None)
    assert name in _names(surface, [name])


def test_an_empty_report_means_no_client_tools_at_all() -> None:
    """验证页面上报空列表时不下发任何客户端工具。"""
    names = _names("dashboard-editor", [])
    client = {spec.name for spec in TOOL_SPECS if spec.runs_on == "client"}
    assert names & client == set()


def test_without_a_report_the_skill_declarations_decide() -> None:
    """验证未上报能力列表时回退按技能声明决定可见工具。"""
    names = _names("dashboard-editor", None)
    assert "dashboard.write_binding" in names
    assert "dashboard.capture" in names


def test_unknown_reported_names_are_ignored() -> None:
    """验证页面上报的未知工具名会被忽略。"""
    names = _names("dashboard-editor", ["dashboard.paint_it_gold"])
    assert "dashboard.paint_it_gold" not in names


def test_the_original_spec_order_is_kept() -> None:
    """验证筛选后的工具保持原始规格声明顺序。"""
    picked = [spec.name for spec in specs_for("dashboard-editor", None)]
    reference = [spec.name for spec in TOOL_SPECS if spec.name in set(picked)]
    assert picked == reference


def test_the_ask_tool_is_offered_on_every_surface_that_reports_it() -> None:
    """验证内建提问工具在所有上报了它的工作面均可用。"""
    for surface in SURFACE_KINDS:
        assert ASK in _names(surface, [ASK])


def test_the_ask_tool_is_not_offered_to_a_page_that_never_reported_it() -> None:
    """验证未上报内建提问工具的工作面不会收到该工具。"""
    for surface in SURFACE_KINDS:
        assert ASK not in _names(surface, [])
        assert ASK not in _names(surface, None)


def test_cross_module_read_tools_are_visible_on_every_surface() -> None:
    """验证跨模块读取工具在所有工作面均可见且均有对应规格。"""
    for surface in SURFACE_KINDS:
        names = _names(surface, [])
        assert set(CROSS_MODULE_READ_TOOLS) <= names


@pytest.mark.parametrize(
    ("surface", "read", "marker"),
    [
        (
            "twin-editor",
            "dashboard.read_values",
            "capability.dashboard.read_values.v2",
        ),
        ("dashboard-editor", "dashboard.read_values", "dashboard.list_nodes"),
        ("report-editor", "report.read_draft", "report.read_content"),
    ],
)
def test_existing_read_names_follow_the_reported_paging_version(
    surface: str, read: str, marker: str
) -> None:
    """验证既有读取工具随页面上报能力切换分页参数版本。

    Args: surface, read, marker。
    """
    old = next(spec for spec in specs_for(surface, [read]) if spec.name == read)
    new = next(
        spec for spec in specs_for(surface, [read, marker]) if spec.name == read
    )
    assert "offset" not in old.parameters["properties"]
    assert "offset" in new.parameters["properties"]
