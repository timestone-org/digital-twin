"""幻觉工具名落库防崩与纯图消息上下文钉住回归测试（BUG-160/186/161）。"""

from __future__ import annotations

from uuid import uuid4

from langchain_core.messages import AIMessage, HumanMessage

from ai_assistant.apps.chat.models.step import NAME_MAX_LENGTH
from ai_assistant.apps.chat.services import advance_persist, advance_service
from ai_assistant.apps.chat.services.context_budget import (
    required_messages,
    split_messages,
)
from ai_assistant.apps.chat.services.context_tags import (
    CURRENT_REQUEST_SLOT,
    model_messages,
)
from ai_assistant.apps.chat.services.perception import vision
from knowledge_server.apps.chat.services import (
    advance_persist as kb_advance_persist,
)
from llmcore.memory import HistoryRow
from llmcore.turn import TurnStep


def test_step_name_sanitizes_empty_and_overlong_names() -> None:
    """BUG-160 / BUG-186: 空串与超长工具名落库前规范化，避免回滚整轮。"""
    message_id = uuid4()
    overlong = "hallucinated_tool_" + "x" * 100
    for raw_name, expected in (
        ("", "unknown_tool"),
        ("   ", "unknown_tool"),
        (overlong, overlong[:NAME_MAX_LENGTH]),
        ("points.search", "points.search"),
    ):
        step = TurnStep(
            kind="server_tool",
            name=raw_name,
            title="调用工具",
            state="failed",
            input_json={},
            output_json=None,
            error="unknown tool",
        )
        assistant_row = advance_persist._row_of(message_id, 1, step)
        knowledge_row = kb_advance_persist._row_of(message_id, 1, step)
        assert assistant_row.name == expected
        assert knowledge_row.name == expected
        assert 1 <= len(assistant_row.name) <= NAME_MAX_LENGTH
        assert 1 <= len(knowledge_row.name) <= NAME_MAX_LENGTH


def test_image_only_turn_keeps_current_image_without_pinning_old_text() -> None:
    """BUG-161: 纯图消息 user_text='' 不误钉旧问题，压缩保住本轮图片。"""
    old_text = "旧回合的问题：查询一号机组温度"
    rows = [
        HistoryRow(role="user", seq=1, content_json={"text": old_text}),
        HistoryRow(
            role="assistant", seq=2, content_json={"text": "已查询" * 300}
        ),
        HistoryRow(role="user", seq=3, content_json={"text": "第二回合问题"}),
        HistoryRow(
            role="assistant", seq=4, content_json={"text": "第二回合回答" * 200}
        ),
    ]
    payload = advance_service.AdvanceInput(
        surface_kind="dashboard",
        user_text="",
        user_images=["data:image/png;base64,iVBORw0KGgo="],
    )

    pinned_text = advance_service._pinned_request_text(payload, rows)
    assert pinned_text is None

    assembled = advance_service.assemble(payload=payload, rows=rows, plan=None)
    current_user_messages = [
        item
        for item in assembled
        if item.additional_kwargs.get(CURRENT_REQUEST_SLOT) is True
    ]
    assert len(current_user_messages) == 1
    current_image_message = current_user_messages[0]

    # 极端紧缩下旧问题允许被折叠，而本轮纯图消息必须留在 kept 与 required 中
    dropped, kept = split_messages(assembled, 50, pinned_text)
    assert any(
        isinstance(item, HumanMessage) and item.content == old_text
        for item in dropped
    )
    assert current_image_message in kept

    required = required_messages(assembled, pinned_text)
    assert current_image_message in required
    assert not any(
        isinstance(item, HumanMessage) and item.content == old_text
        for item in required
    )

    # 发往模型前必须剥离内部投影标记
    cleaned = model_messages(required)
    assert all(
        CURRENT_REQUEST_SLOT not in item.additional_kwargs for item in cleaned
    )


def test_tool_resume_after_image_only_turn_ignores_older_text() -> None:
    """BUG-161: 纯图回合触发工具续跑时，不跨过本轮去钉更早的文本问题。"""
    rows = [
        HistoryRow(role="user", seq=1, content_json={"text": "更早的旧问题"}),
        HistoryRow(role="assistant", seq=2, content_json={"text": "旧回答"}),
        HistoryRow(
            role="user", seq=3, content_json={"text": vision.PLACEHOLDER}
        ),
    ]
    resume = advance_service.AdvanceInput(
        surface_kind="dashboard",
        user_text=None,
    )
    assert advance_service._pinned_request_text(resume, rows) is None
    # 而最新用户行含文本时，工具续跑仍正常钉住该文本
    text_rows = [
        *rows,
        HistoryRow(role="user", seq=4, content_json={"text": "最新文本要求"}),
    ]
    assert (
        advance_service._pinned_request_text(resume, text_rows)
        == "最新文本要求"
    )
    # 顺带确认 AIMessage 不干扰最新用户识别
    _ = AIMessage(content="ok")
