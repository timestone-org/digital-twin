"""验证技能清单、工具声明与服务端实现之间的契约一致性。"""

from ai_assistant.apps.chat.enums import SURFACE_KINDS
from ai_assistant.apps.chat.services import skill_catalog
from ai_assistant.apps.chat.services.intent.select import specs_for
from ai_assistant.apps.chat.services.planning.plan import is_plan_tool
from ai_assistant.apps.chat.services.tools.providers.knowledge import (
    KnowledgeTools,
)
from ai_assistant.apps.chat.services.tools.providers.memory import MemoryTools
from ai_assistant.apps.chat.services.tools.providers.server import ServerTools
from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS
from ai_assistant.apps.chat.skills import list_skills
from llmcore.skills.tools import METADATA_SPECS

KNOWN_SERVER_TOOLS = frozenset(  # 已登记的服务端工具名称
    spec.name for spec in TOOL_SPECS if spec.runs_on == "server"
)

KNOWN_CLIENT_TOOLS = frozenset(  # 已登记的客户端工具名称
    spec.name for spec in TOOL_SPECS if spec.runs_on == "client"
)

TWIN_2D = "twin2d-editor"  # 二维孪生工作面标识


def test_the_registry_is_not_empty() -> None:
    """验证技能注册表非空。"""
    assert len(list_skills()) > 0


def test_every_skill_targets_only_registered_surfaces() -> None:
    """验证所有技能仅指向已注册的工作面。"""
    unknown = {
        (skill.name, surface)
        for skill in list_skills()
        for surface in skill.surface_kinds
        if surface not in SURFACE_KINDS
    }
    assert unknown == set()


def test_every_skill_targets_at_least_one_surface() -> None:
    """验证每个技能至少绑定一个工作面。"""
    homeless = {
        skill.name for skill in list_skills() if not skill.surface_kinds
    }
    assert homeless == set()


def test_every_skill_declares_only_known_tools() -> None:
    """验证所有技能仅声明已知的服务端与客户端工具。"""
    unknown = {
        (skill.name, tool)
        for skill in list_skills()
        for tool in skill.server_tools
        if tool not in KNOWN_SERVER_TOOLS
    } | {
        (skill.name, tool)
        for skill in list_skills()
        for tool in skill.client_tools
        if tool not in KNOWN_CLIENT_TOOLS
    }
    assert unknown == set()


def test_every_skill_has_readable_instructions() -> None:
    """验证每个技能均提供非空指令正文。"""
    empty = {
        skill.name
        for skill in list_skills()
        if not skill.instructions().strip()
    }
    assert empty == set()


def test_every_skill_summary_is_distinctive_enough_to_choose_by() -> None:
    """验证每个技能简介满足最小长度要求。"""
    too_short = {
        skill.name for skill in list_skills() if len(skill.summary) < 12
    }
    assert too_short == set()


def test_the_catalog_never_leaks_instruction_bodies() -> None:
    """验证技能目录条目不包含指令正文。"""
    fields = {name for entry in skill_catalog() for name in entry.model_dump()}
    assert "instructions" not in fields


def test_the_catalog_is_ordered_by_name() -> None:
    """验证技能目录按名称升序排列。"""
    names = [entry.name for entry in skill_catalog()]
    assert names == sorted(names)


def _implemented() -> set[str]:
    """汇总当前已实现的服务端工具名称。"""
    return {
        *(spec.name for spec in METADATA_SPECS),
        *ServerTools()._handlers(),
        *MemoryTools()._handlers(),
        *KnowledgeTools()._handlers(),
        *(name for name in KNOWN_SERVER_TOOLS if is_plan_tool(name)),
    }


def test_every_server_tool_has_an_implementation_behind_it() -> None:
    """验证每个已声明的服务端工具均有对应实现。"""
    assert KNOWN_SERVER_TOOLS - _implemented() == set()


def test_the_dispatch_table_never_grows_a_tool_nobody_declared() -> None:
    """验证已实现的服务端工具均已登记在规格表中。"""
    assert _implemented() - KNOWN_SERVER_TOOLS == set()


def test_no_skill_claims_the_builtin_ask_tool() -> None:
    """验证没有技能声明内置提问工具。"""
    claimed = {
        skill.name
        for skill in list_skills()
        if "user.ask" in skill.client_tools
    }
    assert claimed == set()


def test_the_2d_twin_surface_is_offered_the_binding_loop() -> None:
    """验证二维孪生工作面提供完整的绑定闭环工具。"""
    offered = {spec.name for spec in specs_for(TWIN_2D, None)}
    assert {
        "dashboard.read_bindings",
        "dashboard.write_binding",
        "dashboard.copy_bindings",
        "dashboard.read_values",
        "dashboard.save",
        "points.resolve",
    } <= offered


def test_the_2d_twin_surface_is_never_offered_a_screenshot() -> None:
    """验证二维孪生工作面不提供截图工具。"""
    offered = {spec.name for spec in specs_for(TWIN_2D, None)}
    assert "dashboard.capture" not in offered
