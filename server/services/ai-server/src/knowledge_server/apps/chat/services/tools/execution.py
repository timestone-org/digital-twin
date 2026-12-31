"""提供知识库会话范围校验与工具执行器之间的适配层。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, cast

from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.tools import BaseTool

from knowledge_server.apps.chat.services.scope import BaseOutOfScope
from knowledge_server.apps.chat.services.tools.knowledge import (
    EMPTY_LIBRARY,
    SEARCH,
)
from llmcore import ModelChoice
from llmcore.deltas import DeltaSink
from llmcore.tools.execution import failure
from llmcore.tools.registry import ToolRegistry
from llmcore.turn import Responder


@dataclass
class ScopedTurn:
    """封装受会话知识库范围约束的工具执行与模型响应适配器。"""

    registry: ToolRegistry
    model: Responder
    empty_searches: int = 0

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """执行已授权工具并将越界错误转换为工具失败结果。

        Args: name, arguments。
        """
        try:
            result: object = await self.registry.run(name, arguments)
        except BaseOutOfScope as error:
            raise failure(
                "out_of_scope",
                str(error),
                "先列出范围内的库；需要其它库时由用户修改会话范围。",
            ) from error
        if name == SEARCH:
            if _empty_result(result):
                self.empty_searches += 1
            else:
                self.empty_searches = 0
        return result

    async def respond(
        self,
        *,
        choice: ModelChoice,
        messages: list[BaseMessage],
        tools: Sequence[dict[str, Any] | BaseTool],
        on_delta: DeltaSink | None = None,
    ) -> AIMessage:
        """在重复检索确认空库时直接结束回复，否则转发模型调用。

        Args: choice, messages, tools, on_delta。
        """
        if self.empty_searches > 1:
            if on_delta is not None:
                on_delta("text", EMPTY_LIBRARY)
            return AIMessage(content=EMPTY_LIBRARY)
        return await self.model.respond(
            choice=choice, messages=messages, tools=tools, on_delta=on_delta
        )


def _empty_result(value: object) -> bool:
    """判断工具返回结果是否标记为空知识库。

    Args: value。
    """
    if not isinstance(value, dict):
        return False
    return cast("dict[str, object]", value).get("empty_library") is True
