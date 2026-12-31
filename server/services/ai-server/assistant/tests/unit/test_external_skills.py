"""验证外置技能目录通过工具执行器与权限筛选的加载与访问契约。"""

import dataclasses
from pathlib import Path
from typing import Any, cast

from ai_assistant.apps.chat.services.intent.select import specs_for
from ai_assistant.apps.chat.services.tools.execution import ToolExecutor
from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS
from ai_assistant.apps.chat.skills import (
    SkillCatalog,
    default_catalog,
    load_catalog,
)


def _external(root: Path) -> SkillCatalog:
    """在指定目录下创建测试外置技能并加载目录。Args: root。"""
    directory = root / "ext-skill"
    (directory / "references").mkdir(parents=True)
    (directory / "SKILL.md").write_text(
        "---\nname: ext-skill\ndescription: 外置的一份技能，读参考再动手。\n"
        "---\n\n先读 references/guide.md 再改。\n"
    )
    (directory / "references/guide.md").write_text("第一行\n第二行\n")
    return load_catalog(root)


async def _unused(name: str, arguments: dict[str, Any]) -> object:
    """断言元数据工具调用不会落到业务工具执行器。Args: name, arguments。"""
    raise AssertionError(f"不应调用业务工具 {name}：{arguments}")


async def test_an_external_skill_loads_through_the_tool_executor(
    tmp_path: Path,
) -> None:
    """验证外置技能可通过工具执行器正常加载。Args: tmp_path。"""
    executor = ToolExecutor(TOOL_SPECS, _external(tmp_path).skills, _unused)
    got = await executor("skills.load", {"name": "ext-skill"})
    assert isinstance(got, dict)
    body = cast("dict[str, object]", got)
    assert body["ok"] is True
    assert "references/guide.md" in str(body["instructions"])


async def test_an_external_skill_resource_is_readable(tmp_path: Path) -> None:
    """验证外置技能附带的参考资源可被读取。Args: tmp_path。"""
    executor = ToolExecutor(TOOL_SPECS, _external(tmp_path).skills, _unused)
    got = await executor(
        "skills.read_resource",
        {"name": "ext-skill", "path": "references/guide.md"},
    )
    assert "第二行" in str(got)


async def test_builtin_skills_still_load_through_the_tool_executor() -> None:
    """验证默认目录中的内置技能可通过工具执行器正常加载。"""
    executor = ToolExecutor(TOOL_SPECS, default_catalog().skills, _unused)
    got = await executor("skills.load", {"name": "dashboard-binding"})
    assert isinstance(got, dict)
    assert got["ok"] is True


def test_tool_selection_enforces_external_skill_permissions(
    tmp_path: Path,
) -> None:
    """验证工具筛选按要求校验外置技能的权限码。Args: tmp_path。"""
    (skill,) = (
        one for one in _external(tmp_path).skills if one.name == "ext-skill"
    )
    guarded = dataclasses.replace(
        skill, required_codes=("x:use",), server_tools=("formula.validate",)
    )
    denied = {
        spec.name
        for spec in specs_for(
            "dashboard-editor", [], codes=frozenset(), skills=(guarded,)
        )
    }
    granted = {
        spec.name
        for spec in specs_for(
            "dashboard-editor",
            [],
            codes=frozenset({"x:use"}),
            skills=(guarded,),
        )
    }
    assert "formula.validate" not in denied
    assert "formula.validate" in granted
