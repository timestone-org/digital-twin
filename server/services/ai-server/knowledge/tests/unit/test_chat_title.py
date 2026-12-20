"""验证会话自动命名的模型回复规整与兜底标题契约。"""

import asyncio
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage

from knowledge_server.apps.chat.services.title_service import (
    MAX_TITLE_CHARS,
    _asked,
    _cleaned,
    fallback_title,
)
from llmcore import ModelChoice


async def test_title_generation_disables_reasoning() -> None:
    """验证标题生成请求禁用推理思考。"""
    model = Mock(respond=AsyncMock(return_value=AIMessage(content="水箱温度")))
    assert await _asked(model, "水箱温度是多少", "30 ℃") == "水箱温度"
    assert model.respond.await_args.kwargs["choice"] == ModelChoice(
        kind="summary", effort="none"
    )


async def test_cancelling_the_turn_does_not_trigger_a_fallback_title() -> None:
    """验证取消回合时不触发兜底标题回退。"""
    model = Mock(respond=AsyncMock(side_effect=asyncio.CancelledError))
    with pytest.raises(asyncio.CancelledError):
        await _asked(model, "水箱温度是多少", "30 ℃")


@pytest.mark.parametrize(
    ("raw", "want"),
    [
        ("「冷却水运行参数」。", "冷却水运行参数"),
        ('"设备保养周期"', "设备保养周期"),
        ("【绿色生产指数】", "绿色生产指数"),
        ("冷凝器出口温度上限\n\n", "冷凝器出口温度上限"),
        ("  多余   空格  收拢 ", "多余 空格 收拢"),
    ],
)
def test_the_model_reply_is_tidied_into_a_list_row(raw: str, want: str) -> None:
    """验证模型回复会剥除首尾引号标点并收拢空白。

    Args: raw, want。
    """
    assert _cleaned(raw) == want


def test_a_long_reply_is_cut_to_the_row_width() -> None:
    """验证超长模型回复会按标题最大长度截断。"""
    made = _cleaned("这是一个非常非常长的标题超过十六个字了应该被截断")
    assert len(made) == MAX_TITLE_CHARS


def test_a_reply_that_is_only_punctuation_becomes_empty() -> None:
    """验证纯标点或空回复会归一化为空串。"""
    assert _cleaned("。。。") == ""
    assert _cleaned("") == ""


def test_the_fallback_takes_the_head_of_what_the_user_asked() -> None:
    """验证兜底标题截取用户提问开头且长度受限。"""
    made = fallback_title("  冷凝器出口温度的上限是多少？另外压差怎么算  ")
    assert made == "冷凝器出口温度的上限是多少？另外"
    assert len(made) == MAX_TITLE_CHARS


def test_the_fallback_collapses_whitespace() -> None:
    """验证兜底标题会收拢连续空白字符。"""
    assert fallback_title("冷却水\n\n出口温度") == "冷却水 出口温度"


class _Blocky:
    """返回块状消息内容的替身模型。"""

    def __init__(self, content: object) -> None:
        """初始化预置消息内容。

        Args: content。
        """
        self.content = content

    async def respond(self, **kwargs: object) -> AIMessage:
        """返回预置内容对应的消息响应。

        Args: **kwargs。
        """
        del kwargs
        return AIMessage(
            content=self.content
        )  # pyright: ignore[reportArgumentType]


async def test_a_title_split_into_content_blocks_is_still_a_title() -> None:
    """验证块状响应中的文本内容仍能提取为标题。"""
    model = _Blocky(
        [
            {
                "type": "reasoning",
                "summary": [{"type": "summary_text", "text": "想想"}],
            },
            {"type": "text", "text": "「冷却水运行参数」。"},
        ]
    )

    made = await _asked(model, "冷却水出口温度上限是多少", "上限 65 ℃")

    assert made == "冷却水运行参数"


async def test_a_block_reply_without_any_text_falls_back() -> None:
    """验证不含文本块的响应返回空串。"""
    model = _Blocky([{"type": "reasoning", "summary": []}])

    assert await _asked(model, "问", "答") == ""
