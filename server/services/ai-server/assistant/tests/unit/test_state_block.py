"""验证每轮重建的状态块位置、不落库约束与工具回执对齐规则。"""

import uuid
from typing import Any

import pytest
from langchain_core.messages import (
    HumanMessage,
    SystemMessage,
    ToolMessage,
)

from ai_assistant.apps.chat.models import ChatMessage
from ai_assistant.apps.chat.services.advance_service import (
    AdvanceInput,
    ClientToolResult,
    assemble,
    incoming_messages,
)
from ai_assistant.apps.chat.services.memory import state_block
from ai_assistant.settings import MAX_TOOL_RESULT_CHARS
from lib.errors import ValidationFailed
from llmcore.memory import HistoryRow

SURFACE = "dashboard-editor"  # 测试用工作面标识

PLAN: dict[str, Any] = {  # 测试用活动计划样本
    "title": "绑完整屏",
    "state": "active",
    "items": [{"title": "绑温度槽", "status": "in_progress", "note": ""}],
}

# 测试用页面快照样本
SHOT: dict[str, Any] = {"node_count": 1, "selected_id": "n7"}


def _rows(count: int) -> list[ChatMessage]:
    """构造指定数量的用户消息历史记录。

    Args: count。
    """
    return [
        ChatMessage(
            session_id=uuid.uuid4(),
            seq=index,
            role="user",
            content_json={"text": f"第 {index} 句"},
        )
        for index in range(1, count + 1)
    ]


def _speaks(text: str) -> AdvanceInput:
    """构造用户发言形态的推进输入样本。

    Args: text。
    """
    return AdvanceInput(
        surface_kind=SURFACE, user_text=text, surface_context=SHOT
    )


def _reports() -> AdvanceInput:
    """构造客户端工具回执形态的推进输入样本。"""
    return AdvanceInput(
        surface_kind=SURFACE,
        tool_results=[ClientToolResult(call_id="c1", output="绑好了")],
        surface_context=SHOT,
    )


def test_the_block_carries_the_snapshot_and_the_plan() -> None:
    """验证渲染后的状态块包含页面快照与当前活动计划项。"""
    body = state_block.render(SHOT, PLAN)
    assert "n7" in body
    assert "你正在做第 1 项：**绑温度槽**" in body


def test_the_block_says_it_is_not_the_user_talking() -> None:
    """验证状态块正文明确声明其内容并非用户输入。"""
    assert "不是用户说的话" in state_block.render(SHOT, PLAN)


def test_nothing_to_report_takes_no_space() -> None:
    """验证无快照且无计划时状态块为空且不生成消息。"""
    assert state_block.render(None, None) == ""
    assert state_block.messages_of(None, None) == []


def test_a_finished_plan_leaves_only_the_snapshot() -> None:
    """验证计划已完成时状态块仅保留快照而省略计划段落。"""
    done = {**PLAN, "state": "done"}
    assert "当前计划" not in state_block.render(SHOT, done)


def test_the_block_is_the_last_message_when_the_user_speaks() -> None:
    """验证用户发言回合组装出的消息序列以状态块结尾。"""
    messages = assemble(payload=_speaks("改标题"), rows=_rows(4), plan=PLAN)

    assert isinstance(messages[0], SystemMessage)
    assert isinstance(messages[-1], HumanMessage)
    assert "<当前状态" in str(messages[-1].content)


def test_the_block_is_the_last_message_when_tools_report_back() -> None:
    """验证工具回执回合组装出的消息序列同样以状态块结尾。"""
    messages = assemble(payload=_reports(), rows=_orphan_rows(), plan=PLAN)

    assert "<当前状态" in str(messages[-1].content)
    assert any("绑好了" in str(message.content) for message in messages)


def test_tool_continuation_keeps_request_outside_message_window() -> None:
    """验证工具续跑时仍保留滑出消息窗口的原始用户请求。"""
    request = "只处理设备 A17，单位用摄氏度；保持只读，禁止保存。"
    rows = [HistoryRow(role="user", seq=1, content_json={"text": request})]
    for index in range(22):
        call_id = f"read-{index}"
        rows.extend(
            [
                HistoryRow(
                    role="assistant",
                    seq=index * 2 + 2,
                    content_json={
                        "tool_calls": [
                            {
                                "id": call_id,
                                "name": "dashboard.read_canvas",
                                "args": {},
                            }
                        ]
                    },
                ),
                HistoryRow(
                    role="tool",
                    seq=index * 2 + 3,
                    content_json={
                        "tool_call_id": call_id,
                        "text": "节点数：12",
                    },
                ),
            ]
        )
    payload = AdvanceInput(surface_kind=SURFACE, tool_results=[])
    messages = assemble(payload=payload, rows=rows, plan=None, summary=None)
    assert sum(one.content == request for one in messages) == 1
    assert isinstance(messages[0], SystemMessage)


def test_structured_client_results_are_bounded_readable_text() -> None:
    """验证结构化客户端回执会序列化为长度受限的可读文本。"""
    result = ClientToolResult(
        call_id="c1",
        output={"name": "冷站设备", "active": True},
    )
    text = result.as_text()
    assert "冷站设备" in text
    assert "active: true" in text

    oversized = ClientToolResult(call_id="c2", output={"text": "长" * 30_000})
    clipped = oversized.as_text()
    assert len(clipped) <= MAX_TOOL_RESULT_CHARS
    assert "截断" in clipped or "省略" in clipped


def test_the_block_never_lands_in_the_database() -> None:
    """验证待落库的输入消息集合不包含瞬时状态块与快照内容。"""
    payload = _speaks("改标题")
    written = "\n".join(str(one.content) for one in incoming_messages(payload))

    assert "<当前状态" not in written
    assert "n7" not in written


def _orphan_rows() -> list[ChatMessage]:
    """构造仅回填部分工具调用结果的历史消息样本。"""
    session = uuid.uuid4()
    bodies: list[tuple[str, dict[str, Any]]] = [
        ("user", {"text": "把这几个框对齐"}),
        (
            "assistant",
            {
                "text": "",
                "tool_calls": [
                    {"name": "dashboard.set_geometry", "args": {}, "id": one}
                    for one in ("c1", "c2", "c3")
                ],
            },
        ),
        ("tool", {"tool_call_id": "c2", "text": "好了"}),
    ]
    return [
        ChatMessage(session_id=session, seq=index, role=role, content_json=body)
        for index, (role, body) in enumerate(bodies, start=1)
    ]


def test_calls_left_without_an_answer_get_one_before_the_next_turn() -> None:
    """验证无回执的工具调用会在下一轮用户发言前补齐未知占位消息。"""
    said = assemble(payload=_speaks("继续"), rows=_orphan_rows(), plan=None)

    filled = [
        one
        for one in said
        if isinstance(one, ToolMessage) and "执行状态未知" in str(one.content)
    ]
    assert [one.tool_call_id for one in filled] == ["c1", "c3"]
    positions = [said.index(one) for one in filled]
    saying = next(
        index
        for index, one in enumerate(said)
        if isinstance(one, HumanMessage) and one.content == "继续"
    )
    assert max(positions) < saying


def test_the_answers_carried_by_this_very_request_are_not_orphans() -> None:
    """验证本轮请求携带的工具回执不会被重复补齐为未知占位。"""
    payload = AdvanceInput(
        surface_kind=SURFACE,
        tool_results=[
            ClientToolResult(call_id="c1", output="好"),
            ClientToolResult(call_id="c3", output="好"),
        ],
        surface_context=SHOT,
    )

    said = assemble(payload=payload, rows=_orphan_rows(), plan=None)

    assert all(
        "执行状态未知" not in str(one.content)
        for one in said
        if isinstance(one, ToolMessage)
    )


def test_late_receipts_follow_the_original_call_in_model_history() -> None:
    """验证延迟到达的工具回执在模型视图中紧随原工具调用排列。"""
    rows = [
        HistoryRow(role="user", seq=1, content_json={"text": "旧要求"}),
        HistoryRow(
            role="assistant",
            seq=2,
            content_json={
                "text": "",
                "tool_calls": [
                    {"id": "old-call", "name": "dashboard.save", "args": {}}
                ],
            },
        ),
        HistoryRow(role="user", seq=3, content_json={"text": "新要求"}),
        HistoryRow(role="assistant", seq=4, content_json={"text": "新回复"}),
        HistoryRow(
            role="tool",
            seq=5,
            content_json={"tool_call_id": "old-call", "text": "实际保存结果"},
        ),
    ]
    messages = assemble(
        payload=AdvanceInput(surface_kind="dashboard-editor", user_text="继续"),
        rows=rows,
        plan=None,
    )
    assert [(message.type, message.content) for message in messages[1:]] == [
        ("human", "旧要求"),
        ("ai", ""),
        ("tool", "实际保存结果"),
        ("human", "新要求"),
        ("ai", "新回复"),
        ("human", "继续"),
    ]
    assert isinstance(messages[3], ToolMessage)
    assert messages[3].tool_call_id == "old-call"


def test_window_excludes_receipts_whose_call_is_no_longer_in_view(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证原调用已滑出窗口时对应的延迟回执不再进入模型视图。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        "ai_assistant.apps.chat.services.advance_service.MAX_HISTORY_MESSAGES",
        2,
    )
    rows = [
        HistoryRow(
            role="assistant",
            seq=1,
            content_json={
                "text": "",
                "tool_calls": [
                    {"id": "old", "name": "dashboard.save", "args": {}}
                ],
            },
        ),
        HistoryRow(role="user", seq=2, content_json={"text": "新要求"}),
        HistoryRow(role="assistant", seq=3, content_json={"text": "新回复"}),
        HistoryRow(
            role="tool",
            seq=4,
            content_json={"tool_call_id": "old", "text": "实际结果"},
        ),
    ]
    messages = assemble(
        payload=AdvanceInput(surface_kind="dashboard-editor", user_text="继续"),
        rows=rows,
        plan=None,
    )
    assert not any(isinstance(message, ToolMessage) for message in messages)
    assert messages[-1].content == "继续"


@pytest.mark.parametrize("ids", [("",), ("a", "a")])
def test_ambiguous_call_ownership_cannot_replay_a_receipt(
    ids: tuple[str, ...],
) -> None:
    """验证调用标识为空或重复时组装过程会拒绝重放回执。

    Args: ids。
    """
    rows = [
        HistoryRow(
            role="assistant",
            seq=index,
            content_json={
                "text": "",
                "tool_calls": [
                    {"id": call_id, "name": "dashboard.save", "args": {}}
                ],
            },
        )
        for index, call_id in enumerate(ids, start=1)
    ]
    with pytest.raises(ValidationFailed, match="无法安全重放"):
        assemble(
            payload=AdvanceInput(
                surface_kind="dashboard-editor", user_text="继续"
            ),
            rows=rows,
            plan=None,
        )


def test_multiple_batches_attach_incoming_results_to_their_own_call() -> None:
    """验证跨多批工具调用时历史与本轮回执均归位到各自原调用后。"""
    rows = [
        HistoryRow(
            role="assistant",
            seq=1,
            content_json={
                "text": "第一批",
                "tool_calls": [
                    {"id": one, "name": "dashboard.save", "args": {}}
                    for one in ("a", "b")
                ],
            },
        ),
        HistoryRow(role="user", seq=2, content_json={"text": "下一批"}),
        HistoryRow(
            role="assistant",
            seq=3,
            content_json={
                "text": "第二批",
                "tool_calls": [
                    {"id": "c", "name": "dashboard.save", "args": {}}
                ],
            },
        ),
        HistoryRow(
            role="tool",
            seq=4,
            content_json={"tool_call_id": "c", "text": "第三项"},
        ),
        HistoryRow(
            role="tool",
            seq=5,
            content_json={"tool_call_id": "a", "text": "第一项"},
        ),
    ]
    payload = AdvanceInput(
        surface_kind="dashboard-editor",
        tool_results=[ClientToolResult(call_id="b", output="第二项")],
    )
    messages = assemble(payload=payload, rows=rows, plan=None)
    assert [(message.type, message.content) for message in messages[1:]] == [
        ("ai", "第一批"),
        ("tool", "第一项"),
        ("tool", "第二项"),
        ("human", "下一批"),
        ("ai", "第二批"),
        ("tool", "第三项"),
    ]
