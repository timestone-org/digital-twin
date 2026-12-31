"""定义推进对话回合的请求入参模型。"""

import json
from typing import Annotated, Any, Self

from pydantic import Field, field_validator, model_validator

from ai_assistant.apps.chat.schemas.common import InputModel
from ai_assistant.apps.chat.schemas.session import SurfaceKind
from ai_assistant.settings import MAX_IMAGE_CHARS

MAX_TOOL_RESULTS = 128  # 单次工具回填最大条数
MAX_USER_TEXT = 4000  # 单条用户输入文本最大长度
MAX_USER_IMAGES = 4  # 单次用户发话最大图片数
MAX_SURFACE_LABEL = 64  # 工作面显示名称最大长度
MAX_CLIENT_TOOLS = 64  # 单轮上报客户端工具名上限
MAX_TOOL_NAME = 64  # 单个工具名称最大长度
MAX_SURFACE_CONTEXT_CHARS = 40_000  # 工作面快照序列化字符上限


class ToolResultIn(InputModel):
    """单个客户端工具执行结果的回填载荷。"""

    call_id: str = Field(min_length=1, max_length=128)
    output: Any = None
    error: str | None = Field(default=None, max_length=1000)

    @field_validator("output")
    @classmethod
    def check_size(cls, given: Any) -> Any:
        """校验字符串形式的工具输出长度不超过上限。

        Args: given。
        """
        if isinstance(given, str) and len(given) > MAX_IMAGE_CHARS:
            raise ValueError("工具产出太大，截图请先缩小再传")
        return given


class AdvanceIn(InputModel):
    """推进一个对话回合的请求载荷。"""

    surface_kind: SurfaceKind
    surface_label: str = Field(default="", max_length=MAX_SURFACE_LABEL)
    surface_context: dict[str, Any] | None = None
    user_text: str | None = Field(default=None, max_length=MAX_USER_TEXT)
    user_images: list[
        Annotated[str, Field(min_length=1, max_length=MAX_IMAGE_CHARS)]
    ] = Field(default_factory=list[str], max_length=MAX_USER_IMAGES)
    tool_results: list[ToolResultIn] = Field(
        default_factory=list[ToolResultIn], max_length=MAX_TOOL_RESULTS
    )
    client_tools: (
        list[Annotated[str, Field(min_length=1, max_length=MAX_TOOL_NAME)]]
        | None
    ) = Field(default=None, max_length=MAX_CLIENT_TOOLS)

    @field_validator("surface_context")
    @classmethod
    def check_context_size(
        cls, given: dict[str, Any] | None
    ) -> dict[str, Any] | None:
        """校验工作面快照序列化后不超过长度上限。

        Args: given。
        """
        if given is None:
            return None
        body = json.dumps(given, ensure_ascii=False, default=str)
        if len(body) > MAX_SURFACE_CONTEXT_CHARS:
            raise ValueError("工作面快照太大，请只带摘要")
        return given

    @model_validator(mode="after")
    def check_exactly_one_source(self) -> Self:
        """校验用户输入与工具回填互斥且必填其一，图片仅随用户输入提交。"""
        has_text = self.user_text is not None
        has_results = bool(self.tool_results)
        if has_text == has_results:
            raise ValueError("user_text 与 tool_results 必须二选一")
        if self.user_images and not has_text:
            raise ValueError("user_images 只能跟着 user_text 一起发")
        return self
