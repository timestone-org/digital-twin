"""验证工具来源注册表的顺序、唯一性与端口契约（ADR-0029）。"""

from typing import Any

import pytest

from ai_assistant.apps.chat.services.tools.providers.client import ClientTools
from ai_assistant.apps.chat.services.tools.providers.client_specs import (
    core,
    interaction,
    look,
    report,
    twin,
    twin2d,
)
from ai_assistant.apps.chat.services.tools.providers.knowledge import (
    KNOWLEDGE_SPECS,
)
from ai_assistant.apps.chat.services.tools.providers.memory import (
    MEMORY_SPECS,
)
from ai_assistant.apps.chat.services.tools.providers.server import ServerTools
from ai_assistant.apps.chat.services.tools.providers.server_specs import (
    SERVER_SPECS,
)
from ai_assistant.apps.chat.services.tools.registry import (
    ProviderDeps,
    all_specs,
    build_registry,
)
from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS
from llmcore.tools.ports import (
    RunsElsewhere,
    ToolProvider,
    UnknownTool,
)
from llmcore.tools.registry import DuplicateTool, registry_of
from llmcore.tools.shapes import ToolSpec


class _Clashing:
    """模拟与服务端工具重名的测试工具来源。"""

    name = "clashing"

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回与服务端首项冲突的工具规格。"""
        return (SERVER_SPECS[0],)

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """拒绝执行任意工具调用。Args: name, arguments。"""
        raise UnknownTool(f"{name} 收到 {len(arguments)} 个入参")


def test_the_registry_keeps_the_declared_order() -> None:
    """验证注册表保持各来源工具规格的声明顺序。"""
    expected = (
        SERVER_SPECS
        + MEMORY_SPECS
        + KNOWLEDGE_SPECS
        + core.CLIENT_SPECS
        + report.REPORT_SPECS
        + twin.TWIN_SPECS
        + interaction.INTERACTION_SPECS
        + look.LOOK_SPECS
        + twin2d.TWIN2D_SPECS
    )
    assert [spec.name for spec in all_specs()] == [
        spec.name for spec in expected
    ]


def test_the_skill_loader_is_exclusive_and_says_to_call_it_alone() -> None:
    """验证技能加载工具为独占调用且描述包含单独调用要求。"""
    loader = next(spec for spec in SERVER_SPECS if spec.name == "skills.load")

    assert loader.is_exclusive is True
    assert "必须单独调用" in loader.description


def test_the_module_level_table_is_the_registry_snapshot() -> None:
    """验证模块级工具规格表与注册表快照一致。"""
    assert all_specs() == TOOL_SPECS


def test_specs_do_not_depend_on_the_request_context() -> None:
    """验证工具规格列表不随请求上下文变化。"""
    bare = [spec.name for spec in build_registry().specs]
    bound = [
        spec.name
        for spec in build_registry(
            ProviderDeps(headers={"x-user-id": "u1"})
        ).specs
    ]
    assert bare == bound


def test_two_sources_may_not_claim_the_same_tool_name() -> None:
    """验证不同工具来源声明同名工具时在装配期报错。"""
    with pytest.raises(DuplicateTool) as caught:
        registry_of((ServerTools(), _Clashing()))
    assert SERVER_SPECS[0].name in str(caught.value)


def test_the_live_registry_has_no_duplicate_names() -> None:
    """验证默认装配的工具注册表无重复工具名。"""
    names = [spec.name for spec in all_specs()]
    assert len(names) == len(set(names))


def test_every_declared_tool_has_exactly_one_owner() -> None:
    """验证每个已声明工具均对应唯一来源归属。"""
    registry = build_registry()
    assert set(registry.owners) == {spec.name for spec in registry.specs}


@pytest.mark.asyncio
async def test_a_client_tool_reaching_the_server_says_so_out_loud() -> None:
    """验证在服务端调用客户端工具时显式抛出异端执行异常。"""
    picked = core.CLIENT_SPECS[0].name
    with pytest.raises(RunsElsewhere) as caught:
        await build_registry().run(picked, {})
    assert picked in str(caught.value)


@pytest.mark.asyncio
async def test_an_unknown_name_is_not_answered_with_an_empty_result() -> None:
    """验证调用未知工具名时显式抛出未知工具异常。"""
    with pytest.raises(UnknownTool):
        await build_registry().run("nothing.like_this", {})


def test_both_shipped_sources_satisfy_the_port() -> None:
    """验证所有内置工具来源均符合 ToolProvider 协议。"""
    for provider in build_registry().providers:
        assert isinstance(provider, ToolProvider)


def test_the_client_source_declares_every_client_spec() -> None:
    """验证客户端工具来源包含全部客户端工具规格。"""
    listed = {spec.name for spec in ClientTools().specs()}
    for batch in (
        core.CLIENT_SPECS,
        report.REPORT_SPECS,
        twin.TWIN_SPECS,
        interaction.INTERACTION_SPECS,
        look.LOOK_SPECS,
    ):
        assert {spec.name for spec in batch} <= listed


def test_twin_folder_tools_keep_their_inputs_unambiguous() -> None:
    """验证孪生目录与实体相关工具的入参约束互不混淆。"""
    specs = {spec.name: spec for spec in twin.TWIN_SPECS}
    read = specs["twin.read_config"].parameters
    folders = specs["twin.list_folders"].parameters
    entities = specs["twin.list_entities"].parameters
    detail = specs["twin.read_entity"].parameters
    properties = entities["properties"]

    assert read["properties"]["section"]["enum"] == twin.SINGLETON_SECTIONS
    assert folders["properties"]["section"]["enum"] == twin.ENTITY_SECTIONS
    assert folders["properties"]["limit"]["maximum"] == 20
    assert properties["section"]["enum"] == twin.ENTITY_SECTIONS
    assert entities["required"] == ["section"]
    assert detail["required"] == ["section", "id"]
    assert "twin.list_folders" in properties["folder_id"]["description"]


def test_twin_unrestricted_folder_inputs_include_root_entities() -> None:
    """验证孪生实体列表支持空值目录筛选以覆盖根目录实体。"""
    spec = next(
        spec
        for spec in ClientTools().specs()
        if spec.name == "twin.list_entities"
    )
    folder = spec.parameters["properties"]["folder_id"]

    assert folder["type"] == ["string", "null"]
    assert "folder_id" not in spec.parameters["required"]
    assert "minLength" not in folder
    assert "根目录" in spec.description
    for meaning in ("省略", "空字符串", "null", "不限定文件夹"):
        assert meaning in folder["description"]


def test_twin_entity_identity_remains_required_text() -> None:
    """验证孪生实体类型与标识保持必填字符串契约。"""
    specs = {spec.name: spec for spec in twin.TWIN_SPECS}
    entities = specs["twin.list_entities"].parameters
    detail = specs["twin.read_entity"].parameters

    assert entities["properties"]["section"]["type"] == "string"
    assert detail["properties"]["id"]["type"] == "string"
    assert detail["required"] == ["section", "id"]


def test_report_set_page_spec_bounds_match_backend_page_settings() -> None:
    """验证报表页面设置工具的字号与边距边界契约。"""
    spec = next(
        item for item in report.REPORT_SPECS if item.name == "report.set_page"
    )
    properties = spec.parameters["properties"]
    assert properties["font_size_pt"]["minimum"] == 6
    assert properties["font_size_pt"]["maximum"] == 72
    for key in (
        "margin_top_cm",
        "margin_bottom_cm",
        "margin_left_cm",
        "margin_right_cm",
    ):
        assert properties[key]["minimum"] == 0
        assert properties[key]["maximum"] == 10
