"""知识库范围拒绝与公共工具执行器之间的适配。"""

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
    """只记录本轮服务端已确认的空库，检索故障和无匹配不触发。"""

    registry: ToolRegistry
    model: Responder
    empty_searches: int = 0

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """执行已授权的工具。Args: name, arguments。"""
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
        """重复搜索空库时结束。Args: choice, messages, tools, on_delta。"""
        if self.empty_searches > 1:
            if on_delta is not None:
                on_delta("text", EMPTY_LIBRARY)
            return AIMessage(content=EMPTY_LIBRARY)
        return await self.model.respond(
            choice=choice, messages=messages, tools=tools, on_delta=on_delta
        )


def _empty_result(value: object) -> bool:
    if not isinstance(value, dict):
        return False
    return cast("dict[str, object]", value).get("empty_library") is True
