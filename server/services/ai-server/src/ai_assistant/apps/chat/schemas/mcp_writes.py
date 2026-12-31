"""定义 MCP 写确认流程的请求与响应模型。"""

from typing import Any

from pydantic import Field, StrictBool

from ai_assistant.apps.chat.schemas.common import InputModel, OutputModel, Utc


class McpWritePrepareOut(OutputModel):
    """服务端准备的写操作摘要与单次确认票据。"""

    call_id: str
    tool_name: str
    arguments: dict[str, Any]
    target: str
    impact: str
    ticket: str
    expires_at: Utc


class McpWriteDecisionIn(InputModel):
    """提交对写操作票据的确认或取消决定。"""

    ticket: str = Field(min_length=32, max_length=256)
    confirm: StrictBool


class McpWriteResultOut(OutputModel):
    """写操作实际执行结果或取消回执。"""

    call_id: str
    output: Any = None
    error: str | None = None


class McpWritePrepareIn(InputModel):
    """创建写操作确认票据的空请求体。"""
