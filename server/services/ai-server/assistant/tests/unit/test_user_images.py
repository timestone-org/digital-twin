"""验证用户随消息粘贴图片时的视觉分流、消息形状与持久化脱敏契约。"""

import pytest
from pydantic import ValidationError

from ai_assistant.apps.chat.models import ChatMessage
from ai_assistant.apps.chat.schemas.advance import AdvanceIn
from ai_assistant.apps.chat.services.advance_service import (
    AdvanceInput,
    ClientToolResult,
    has_image,
    incoming_messages,
)
from ai_assistant.apps.chat.services.perception import vision
from llmcore.memory import history

PNG = "data:image/png;base64,iVBORw0KGgo="  # 示例 PNG 数据 URI


def _said(text: str, images: list[str] | None = None) -> AdvanceInput:
    """构造携带可选图片列表的用户回合输入。

    Args: text, images。
    """
    return AdvanceInput(
        surface_kind="dashboard-editor",
        user_text=text,
        user_images=images or [],
    )


def test_a_turn_with_a_pasted_picture_goes_to_the_vision_lane() -> None:
    """验证本轮携带用户贴图时会路由至视觉档。"""
    assert has_image(_said("照着这张图摆", [PNG])) is True


def test_a_turn_without_one_stays_on_the_chat_lane() -> None:
    """验证本轮未携带图片时保持在普通对话档。"""
    assert has_image(_said("再加一个卡片")) is False


def test_a_plain_sentence_is_still_a_bare_string() -> None:
    """验证无图片输入的消息内容仍为纯字符串。"""
    messages = incoming_messages(_said("加一个数值卡"))
    assert messages[0].content == "加一个数值卡"


def test_the_sentence_and_its_pictures_ride_one_message() -> None:
    """验证同一轮的文字与图片合并在同一条用户消息中。"""
    messages = incoming_messages(_said("照着这张图摆", [PNG]))
    assert len(messages) == 1
    blocks = messages[0].content
    assert isinstance(blocks, list)
    assert blocks[0] == {"type": "text", "text": "照着这张图摆"}
    assert blocks[1] == {"type": "image_url", "image_url": {"url": PNG}}


def test_a_pasted_picture_never_reaches_the_database() -> None:
    """验证用户贴图持久化时被替换为占位符而不落库原图。"""
    role, body = history.to_content(vision.user_message("看这个", [PNG]))
    assert role == "user"
    assert PNG not in body["text"]
    assert vision.PLACEHOLDER in body["text"]


def test_the_replayed_sentence_keeps_the_words_and_drops_the_bytes() -> None:
    """验证历史重放保留原始文字并去除图片载荷。"""
    _role, body = history.to_content(vision.user_message("看这个", [PNG]))
    row = ChatMessage(session_id=None, seq=1, role="user", content_json=body)
    replayed = history.to_message(row)
    assert "看这个" in str(replayed.content)
    assert PNG not in str(replayed.content)


def test_the_placeholder_does_not_call_a_pasted_photo_a_screenshot() -> None:
    """验证贴图占位符使用通用图片表述而非截图。"""
    assert vision.PLACEHOLDER == "[图片]"


def test_pictures_may_not_ride_along_with_tool_results() -> None:
    """验证工具回执请求中不允许同时携带用户贴图。"""
    with pytest.raises(ValidationError, match="user_images"):
        AdvanceIn(
            surface_kind="dashboard-editor",
            tool_results=[{"call_id": "c1", "output": 1}],  # type: ignore[list-item]  # 理由：入参就是线形字典
            user_images=[PNG],
        )


def test_too_many_pictures_are_refused_at_the_door() -> None:
    """验证超出数量上限的用户贴图在入参校验阶段被拒绝。"""
    with pytest.raises(ValidationError):
        AdvanceIn(
            surface_kind="dashboard-editor",
            user_text="看这些",
            user_images=[PNG] * 5,
        )


def test_a_tool_screenshot_and_a_pasted_one_share_the_same_lane() -> None:
    """验证工具截图与用户贴图共用同一视觉档判定。"""
    shot = AdvanceInput(
        surface_kind="dashboard-editor",
        tool_results=[ClientToolResult(call_id="c1", output=PNG)],
    )
    assert has_image(shot) is True
