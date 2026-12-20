"""定义对话回合内图片附件与工具截图的消息封装及占位文本。"""

from typing import Any

from langchain_core.messages import BaseMessage, HumanMessage

PLACEHOLDER = "[图片]"  # 持久化与重放时的图片占位文本

_PREFIX = "data:image/"  # 内嵌图片数据 URI 前缀

HANDOFF = "截图好了，图在下一条消息里。"  # 工具消息中的截图交接提示


def is_image(value: object) -> bool:
    """判断工具产出是否为内嵌图片数据 URI。

    Args: value。
    """
    return isinstance(value, str) and value.startswith(_PREFIX)


def user_message(text: str, uris: list[str]) -> BaseMessage:
    """构造包含文本及可选图片附件的用户消息。

    Args: text, uris（已校验的图片数据 URI 列表）。
    """
    if not uris:
        return HumanMessage(content=text)
    blocks: list[str | dict[Any, Any]] = [{"type": "text", "text": text}]
    blocks.extend(
        {"type": "image_url", "image_url": {"url": one}} for one in uris
    )
    return HumanMessage(content=blocks)


def image_message(uri: str) -> BaseMessage:
    """将单张画布截图封装为用户消息。

    Args: uri（图片数据 URI）。
    """
    return HumanMessage(
        content=[
            {"type": "text", "text": "这是当前画布的截图。"},
            {"type": "image_url", "image_url": {"url": uri}},
        ]
    )
