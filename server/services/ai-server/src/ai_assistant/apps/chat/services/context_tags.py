"""模型输入投影内部标记及发送前清理。"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from collections.abc import Sequence

    from langchain_core.messages import BaseMessage

STATE_SLOT: Final[str] = "assistant_state_snapshot"  # 状态快照消息标记
IMAGE_CALL_ID: Final[str] = "assistant_image_call_id"  # 图片关联调用标记
CURRENT_REQUEST_SLOT: Final[str] = "assistant_current_request"  # 当前请求标记
_PROJECTION_TAGS: Final[tuple[str, ...]] = (  # 需清理的内部标记集合
    STATE_SLOT,
    IMAGE_CALL_ID,
    CURRENT_REQUEST_SLOT,
)


def model_messages(messages: Sequence[BaseMessage]) -> list[BaseMessage]:
    """发送前移除消息中的内部投影标记。Args: messages。"""
    return [
        (
            message.model_copy(
                update={
                    "additional_kwargs": {
                        key: value
                        for key, value in message.additional_kwargs.items()
                        if key not in _PROJECTION_TAGS
                    }
                }
            )
            if any(tag in message.additional_kwargs for tag in _PROJECTION_TAGS)
            else message
        )
        for message in messages
    ]
