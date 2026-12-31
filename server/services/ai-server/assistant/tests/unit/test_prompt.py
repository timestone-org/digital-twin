"""验证常驻系统提示词的技能清单裁剪、体积上限与关键行为指引契约。"""

from ai_assistant.apps.chat.services.memory.prompt import build_system_prompt
from ai_assistant.apps.chat.skills import find_skill, skills_for

MAX_CHARS = 1800  # 常驻提示词字数上限


def test_the_roster_lists_every_skill_of_the_surface() -> None:
    """验证常驻提示词列出当前工作面的全部可用技能。"""
    prompt = build_system_prompt("dashboard-editor")
    for skill in skills_for("dashboard-editor"):
        assert skill.name in prompt


def test_the_roster_hides_skills_from_other_surfaces() -> None:
    """验证常驻提示词不展示其他工作面的专用技能。"""
    prompt = build_system_prompt("dashboard-editor")
    assert "formula-author" not in prompt


def test_a_surface_without_skills_says_so() -> None:
    """验证无专用技能的工作面明确说明并保留读取工具可用提示。"""
    prompt = build_system_prompt("no-such-surface")
    assert "没有专用编辑技能" in prompt
    assert "仍可使用本轮提供的读取工具" in prompt


def test_the_resident_prompt_never_carries_a_skill_body() -> None:
    """验证常驻提示词不包含技能正文且不超过字数上限。"""
    prompt = build_system_prompt("dashboard-editor")
    body = find_skill("dashboard-binding")
    assert body is not None
    assert "## 工作顺序" not in prompt
    assert len(prompt) < MAX_CHARS


def test_the_prompt_tells_the_model_how_to_pull_a_skill() -> None:
    """验证常驻提示词指明按需加载技能的工具名。"""
    prompt = build_system_prompt("dashboard-editor")
    assert "skills.load" in prompt


def test_the_prompt_spells_out_the_three_kinds_of_node() -> None:
    """验证常驻提示词区分不同类别的节点术语。"""
    prompt = build_system_prompt("dashboard-editor")
    assert "画布节点" in prompt
    assert "地址空间节点" in prompt


def test_the_prompt_says_who_presses_save() -> None:
    """验证常驻提示词明确助手不会代用户保存。"""
    prompt = build_system_prompt("dashboard-editor")
    assert "不替他保存" in prompt


def test_the_prompt_points_at_where_the_live_state_lives() -> None:
    """验证常驻提示词指明实时状态所在的上下文标签。"""
    prompt = build_system_prompt("dashboard-editor")
    assert "<当前状态>" in prompt


def test_the_prompt_sends_every_question_through_the_ask_tool() -> None:
    """验证常驻提示词要求通过提问工具向用户发起询问。"""
    prompt = build_system_prompt("dashboard-editor")
    assert "user.ask" in prompt
    assert "不要在正文里问一句等他打字" in prompt


def test_the_prompt_tells_the_model_to_look_before_it_asks() -> None:
    """验证常驻提示词要求助手先自行排查再向用户提问。"""
    prompt = build_system_prompt("dashboard-editor")
    assert "能自己查清的不要问" in prompt


def test_the_prompt_gates_the_dangerous_moves_behind_a_question() -> None:
    """验证常驻提示词要求高风险操作先征询用户确认。"""
    prompt = build_system_prompt("dashboard-editor")
    assert "先问再做" in prompt


def test_the_plan_discipline_is_resident() -> None:
    """验证常驻提示词包含计划记录与截图自检指引。"""
    body = build_system_prompt("dashboard-editor")
    assert "plan.write" in body
    assert "截图自检" in body


def test_twin_targets_are_resolved_by_name_without_editor_multiselection() -> (
    None
):
    """验证数字孪生编辑工作面指引按名称定位目标且不要求多选。"""
    prompt = build_system_prompt("twin-editor")
    assert "界面仅支持单选" in prompt
    assert "名称" in prompt
    assert "自行" in prompt
    assert "不要求用户多选" in prompt
    assert "twin-configure" in prompt
    assert "界面仅支持单选" not in build_system_prompt("dashboard-editor")
