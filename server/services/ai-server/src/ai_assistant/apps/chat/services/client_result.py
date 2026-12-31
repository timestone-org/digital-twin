"""客户端工具回执的有界文本与图片占位转换。"""

from dataclasses import dataclass
from typing import Any, cast

from ai_assistant.apps.chat.services.perception import vision
from ai_assistant.settings import MAX_TOOL_RESULT_CHARS
from llmcore.output.tool_text import format_tool_output


@dataclass(frozen=True)
class ClientToolResult:
    """客户端工具执行后返回的结果。"""

    call_id: str
    # 成功产出或拒绝回执
    output: Any = None
    error: str | None = None

    def as_text(self) -> str:
        """将回执转换为有界文本表示。"""
        if self.error is not None:
            return f"失败：{self.error}\n" + format_tool_output(
                _failure_metadata(self.output),
                1200,
            )
        if vision.is_image(self.output):
            return vision.HANDOFF
        return format_tool_output(self.output, MAX_TOOL_RESULT_CHARS)

    def image(self) -> str | None:
        """返回回执中的图片内容；无图片时返回 None。"""
        if not vision.is_image(self.output):
            return None
        return str(self.output)


def _failure_metadata(output: object) -> dict[str, str | bool]:
    """提取客户端工具失败回执的结构化元数据。

    Args: output。
    """
    payload = (
        cast("dict[str, object]", output) if isinstance(output, dict) else {}
    )
    code = payload.get("code")
    if (
        code in ("repeated_failed_call", "batch_stopped_after_repeat")
        and payload.get("execution") == "not_started"
    ):
        return {
            "code": str(code),
            "execution": "not_started",
            "retryable": False,
            "next_action": (
                "本次调用未执行；请核对此前失败的原因和实际状态再继续。"
            ),
        }
    return {
        "code": "client_tool_failed",
        "execution": "unknown",
        "retryable": False,
        "next_action": (
            "先核对当前页面和工具参数；写操作须读回确认实际状态，"
            "再决定是否需要修正。不要重复执行结果未知的操作。"
        ),
    }
