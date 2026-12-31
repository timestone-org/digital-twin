"""验证工具截图在回合中的消息路由、视觉分流与持久化脱敏契约。"""

from typing import Any

import pytest
from langchain_core.messages import HumanMessage, ToolMessage
from pydantic import ValidationError

from ai_assistant.apps.chat.models import ChatMessage
from ai_assistant.apps.chat.schemas.advance import ToolResultIn
from ai_assistant.apps.chat.services.advance_service import (
    AdvanceInput,
    ClientToolResult,
    has_image,
    incoming_messages,
)
from ai_assistant.apps.chat.services.perception import vision
from ai_assistant.settings import MAX_IMAGE_CHARS
from llmcore.memory import history

PNG = "data:image/png;base64,iVBORw0KGgo="  # 示例 PNG 数据 URI


def _shot(output: Any) -> AdvanceInput:
    """构造仅包含单条工具回执的回合输入。

    Args: output。
    """
    return AdvanceInput(
        surface_kind="dashboard-editor",
        tool_results=[ClientToolResult(call_id="c1", output=output)],
    )


def test_a_data_uri_is_recognised_as_a_picture() -> None:
    """验证数据 URI 能被识别为图片而普通文本不会。"""
    assert vision.is_image(PNG) is True
    assert vision.is_image("画布上有三个节点") is False


def test_the_tool_message_only_says_where_the_picture_is() -> None:
    """验证工具回执消息仅携带图片转交说明。"""
    messages = incoming_messages(_shot(PNG))
    tool = messages[0]
    assert isinstance(tool, ToolMessage)
    assert tool.content == vision.HANDOFF


def test_the_picture_rides_in_a_user_message_after_the_tool_replies() -> None:
    """验证图片载荷随后的独立用户消息发送。"""
    messages = incoming_messages(_shot(PNG))
    assert len(messages) == 2
    carrier = messages[1]
    assert isinstance(carrier, HumanMessage)
    blocks = carrier.content
    assert isinstance(blocks, list)
    assert blocks[1] == {"type": "image_url", "image_url": {"url": PNG}}


def test_a_plain_result_brings_no_extra_message() -> None:
    """验证非图片工具结果不会产生额外消息。"""
    messages = incoming_messages(_shot({"node_count": 3}))
    assert len(messages) == 1


def test_the_picture_never_reaches_the_database() -> None:
    """验证图片消息持久化时以占位符替代原图载荷。"""
    role, body = history.to_content(vision.image_message(PNG))
    assert role == "user"
    assert PNG not in body["text"]
    assert vision.PLACEHOLDER in body["text"]


def test_the_replayed_message_says_a_picture_was_here() -> None:
    """验证历史重放消息保留图片占位说明。"""
    _role, body = history.to_content(vision.image_message(PNG))
    row = ChatMessage(session_id=None, seq=1, role="user", content_json=body)
    replayed = history.to_message(row)
    assert vision.PLACEHOLDER in str(replayed.content)


def test_an_oversize_result_is_refused_at_the_door() -> None:
    """验证超长字符串工具结果在入参校验阶段被拒绝。"""
    with pytest.raises(ValidationError):
        ToolResultIn(call_id="c1", output="x" * (MAX_IMAGE_CHARS + 1))


def test_a_long_structured_result_is_not_mistaken_for_an_oversize_image() -> (
    None
):
    """验证长结构化工具结果不会被误判为超限图片。"""
    result = ToolResultIn(call_id="c1", output={"rows": ["x"] * 1000})
    assert result.call_id == "c1"


def test_only_the_round_that_carries_a_picture_goes_to_the_vision_model() -> (
    None
):
    """验证仅携带图片的回合触发视觉档判定。"""
    assert has_image(_shot(PNG)) is True
    assert has_image(_shot({"node_count": 3})) is False
