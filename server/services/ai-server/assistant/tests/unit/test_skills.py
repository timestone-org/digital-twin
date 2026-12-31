"""验证技能注册表的唯一性、按工作面筛选与工具引用一致性。"""

from pathlib import Path

import pytest

from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS
from ai_assistant.apps.chat.skills import (
    SkillInstructionsMissing,
    SkillManifest,
    find_skill,
    list_skills,
    skills_for,
)


def test_every_registered_skill_has_a_unique_name() -> None:
    """验证所有已注册技能名称唯一无重复。"""
    names = [skill.name for skill in list_skills()]
    assert len(names) == len(set(names))


def test_find_skill_returns_none_for_an_unknown_name() -> None:
    """验证按不存在的名称查找技能时返回空值。"""
    assert find_skill("no-such-skill") is None


def test_find_skill_returns_the_manifest_for_a_known_name() -> None:
    """验证按已注册名称可查得对应技能清单。"""
    skill = find_skill("dashboard-binding")
    assert skill is not None
    assert skill.title == "批量绑点"


def test_dataset_surface_offers_the_formula_skill_and_knowledge() -> None:
    """验证台账工作面提供公式编写与知识问答技能。"""
    names = {skill.name for skill in skills_for("dataset-table")}
    assert names == {"formula-author", "knowledge-qa"}


def test_dashboard_editor_offers_every_dashboard_skill() -> None:
    """验证大屏编辑器工作面提供全部大屏相关与知识问答技能。"""
    names = {skill.name for skill in skills_for("dashboard-editor")}
    assert names == {
        "dashboard-binding",
        "dashboard-compose",
        "dashboard-interact",
        "dashboard-review",
        "knowledge-qa",
    }


def test_report_editor_offers_template_authoring_and_knowledge() -> None:
    """验证报表编辑器工作面提供模板编写与知识问答技能。"""
    names = {skill.name for skill in skills_for("report-editor")}
    assert names == {"report-template-author", "knowledge-qa"}


def test_twin_editor_offers_binding_and_review() -> None:
    """验证孪生编辑器工作面提供绑点、审阅、孪生配置与知识问答技能。"""
    names = {skill.name for skill in skills_for("twin-editor")}
    assert names == {
        "dashboard-binding",
        "dashboard-review",
        "knowledge-qa",
        "twin-configure",
    }


def test_an_unknown_surface_offers_nothing() -> None:
    """验证未知工作面不会返回任何可用技能。"""
    assert skills_for("no-such-surface") == ()


def test_instructions_missing_is_reported_loudly() -> None:
    """验证技能指令正文缺失时会显式抛出异常。"""
    orphan = SkillManifest(
        name="orphan",
        title="无正文",
        summary="指令正文缺失的技能",
        surface_kinds=("dashboard-editor",),
        directory=Path("/no/such/skill/directory"),
    )
    with pytest.raises(SkillInstructionsMissing):
        orphan.instructions()


def test_every_tool_a_skill_names_really_exists() -> None:
    """验证所有技能引用的工具名均已在工具总表中注册。"""
    known = {spec.name for spec in TOOL_SPECS}
    named = {
        name
        for skill in list_skills()
        for name in (*skill.server_tools, *skill.client_tools)
    }

    assert sorted(named - known) == []


def test_skills_do_not_mix_up_the_two_sides() -> None:
    """验证技能声明的服务端与客户端工具与工具总表归属一致。"""
    side = {spec.name: spec.runs_on for spec in TOOL_SPECS}
    offenders = [
        f"{skill.name}.{name}({side.get(name)})"
        for skill in list_skills()
        for name, want in (
            *((one, "server") for one in skill.server_tools),
            *((one, "client") for one in skill.client_tools),
        )
        if side.get(name) != want
    ]

    assert offenders == []
