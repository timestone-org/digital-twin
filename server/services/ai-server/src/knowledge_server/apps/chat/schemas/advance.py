"""定义推进对话回合的请求体模型。"""

from typing import Annotated, Any, Literal, Self

from pydantic import Field, field_validator, model_validator

from knowledge_server.apps.chat.schemas.common import InputModel

MAX_TOOL_RESULTS = 8  # 单次工具回执最大条数
MAX_USER_TEXT = 4000  # 单次用户提问最大长度


class ToolResultIn(InputModel):
    """描述客户端工具执行完成后提交的回执。"""

    # 模型下发的调用标识
    call_id: str = Field(min_length=1, max_length=128)
    output: Any = None
    error: str | None = Field(default=None, max_length=1000)


class ChatAdvanceIn(InputModel):
    """描述推进对话回合的请求参数。"""

    reasoning_effort: Literal["none", "low", "medium", "high"] | None = None
    user_text: str | None = Field(
        default=None, min_length=1, max_length=MAX_USER_TEXT
    )
    tool_results: list[ToolResultIn] = Field(
        default_factory=list[ToolResultIn], max_length=MAX_TOOL_RESULTS
    )
    # 当前页面声明支持的客户端工具列表
    client_tools: list[Annotated[str, Field(min_length=1, max_length=64)]] = (
        Field(default_factory=list[str], max_length=16)
    )

    @field_validator("user_text")
    @classmethod
    def check_not_blank(cls, value: str | None) -> str | None:
        """拒绝仅包含空白字符的用户提问。

        Args: value。
        """
        if value is not None and not value.strip():
            raise ValueError("user_text 不能只有空白")
        return value

    @model_validator(mode="after")
    def check_exactly_one_source(self) -> Self:
        """校验用户提问与工具回执必须二选一。"""
        has_text = self.user_text is not None
        has_results = bool(self.tool_results)
        if has_text == has_results:
            raise ValueError("user_text 与 tool_results 必须二选一")
        return self
