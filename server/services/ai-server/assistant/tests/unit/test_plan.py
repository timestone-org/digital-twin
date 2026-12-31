"""验证计划子系统的入参校验、状态规整与提示词渲染契约。"""

import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.services.planning import plan as plan_service
from ai_assistant.apps.chat.services.planning.plan import (
    MAX_PLAN_ITEMS,
    PlanInvalid,
    is_plan_tool,
    plan_of,
    render,
)


def test_only_plan_write_belongs_to_the_plan_subsystem() -> None:
    """验证仅 plan.write 工具名属于计划子系统。"""
    assert is_plan_tool("plan.write")
    assert not is_plan_tool("points.search")


def test_a_minimal_plan_gets_defaults_filled() -> None:
    """验证最小计划输入会补齐默认状态与项字段。"""
    plan = plan_of({"items": [{"title": "绑温度槽"}]})
    assert plan["state"] == "active"
    assert plan["items"] == [
        {"title": "绑温度槽", "status": "pending", "note": ""}
    ]


def test_items_must_be_a_nonempty_list() -> None:
    """验证计划项为空或非列表时被拒绝。"""
    with pytest.raises(PlanInvalid):
        plan_of({"items": []})
    with pytest.raises(PlanInvalid):
        plan_of({"items": "绑点"})


def test_an_item_without_title_is_rejected() -> None:
    """验证缺少标题的计划项被拒绝。"""
    with pytest.raises(PlanInvalid):
        plan_of({"items": [{"status": "pending"}]})


def test_an_unknown_status_is_rejected() -> None:
    """验证包含未知状态的计划项被拒绝。"""
    with pytest.raises(PlanInvalid):
        plan_of({"items": [{"title": "a", "status": "doing"}]})


def test_an_oversized_plan_is_rejected() -> None:
    """验证超过数量上限的计划被拒绝。"""
    items = [{"title": f"第 {i} 步"} for i in range(MAX_PLAN_ITEMS + 1)]
    with pytest.raises(PlanInvalid):
        plan_of({"items": items})


def test_only_the_first_in_progress_survives() -> None:
    """验证多个进行中计划项仅保留首项为进行中。"""
    plan = plan_of(
        {
            "items": [
                {"title": "a", "status": "in_progress"},
                {"title": "b", "status": "in_progress"},
            ]
        }
    )
    statuses = [one["status"] for one in plan["items"]]
    assert statuses == ["in_progress", "pending"]


def test_a_fully_terminal_plan_is_done() -> None:
    """验证所有项均为终态时计划整体状态为完成。"""
    plan = plan_of(
        {
            "items": [
                {"title": "a", "status": "done"},
                {"title": "b", "status": "skipped"},
                {"title": "c", "status": "failed"},
            ]
        }
    )
    assert plan["state"] == "done"


def test_render_names_the_in_progress_item() -> None:
    """验证渲染输出显式指出当前进行中的计划项及各状态标记。"""
    plan = plan_of(
        {
            "title": "绑完整屏",
            "items": [
                {"title": "读画布", "status": "done"},
                {"title": "绑温度槽", "status": "in_progress"},
                {"title": "截图自检"},
            ],
        }
    )
    body = render(plan)
    assert "你正在做第 2 项：**绑温度槽**" in body
    assert "[x] 读画布" in body
    assert "[>] 绑温度槽" in body
    assert "[ ] 截图自检" in body


def test_render_points_to_the_next_pending_item_when_idle() -> None:
    """验证无进行中项时渲染输出指向下一个待办项。"""
    plan = plan_of(
        {
            "items": [
                {"title": "读画布", "status": "done"},
                {"title": "绑温度槽"},
            ]
        }
    )
    assert "下一项是第 2 项：**绑温度槽**" in render(plan)


def test_a_done_plan_renders_to_nothing() -> None:
    """验证已完成或空计划渲染为空字符串。"""
    plan = plan_of({"items": [{"title": "a", "status": "done"}]})
    assert render(plan) == ""
    assert render(None) == ""


def test_notes_survive_into_the_rendering() -> None:
    """验证计划项备注会完整保留在渲染结果中。"""
    plan = plan_of(
        {"items": [{"title": "a", "status": "failed", "note": "点位不存在"}]}
    )
    plan["items"].append({"title": "b", "status": "pending", "note": ""})
    plan["state"] = "active"
    assert "（点位不存在）" in render(plan)


async def test_plan_tools_reject_unknown_names() -> None:
    """验证计划工具执行器拒绝未知工具名。"""
    tools = plan_service.PlanTools(
        sessions=_refuse_sessions, chat_session_id=uuid.uuid4()
    )
    with pytest.raises(PlanInvalid):
        await tools.run("plan.explode", {})


def _refuse_sessions() -> "_NeverOpen":
    """返回禁止开启数据库会话的占位上下文管理器。"""
    return _NeverOpen()


class _NeverOpen:
    """在误开数据库会话时立即失败的测试上下文管理器。"""

    async def __aenter__(self) -> AsyncSession:
        """进入上下文时触发断言以阻止访问数据库。"""
        raise AssertionError("这个用例不该开数据库会话")

    async def __aexit__(self, *args: object) -> None:
        """退出占位上下文而不执行清理。

        Args: args。
        """
        return None  # noqa: RET501
