"""为同一批工具调用分配模型输入的剩余额度。"""

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Final

from langchain_core.messages import BaseMessage

from llmcore.errors import ModelRejected
from llmcore.memory.history import sized

MIN_TOOL_RESULT_CHARS: Final[int] = 400  # 单个工具结果最小预留字符数
MESSAGE_FRAME_CHARS: Final[int] = 16  # 单条消息封装开销字符数
RemainingBudget = Callable[
    [Sequence[BaseMessage], Sequence[dict[str, Any]]], int
]


class ToolBatchTooLarge(ModelRejected):
    """表示完整工具批次超出剩余结果预算。"""


@dataclass(frozen=True)
class ToolBudget:
    """管理单回合工具声明与结果字符预算。"""

    schemas: list[dict[str, Any]]
    max_context: int
    max_result: int
    remaining: RemainingBudget | None

    def _left(self, messages: Sequence[BaseMessage]) -> int:
        """计算当前消息与工具声明之外的剩余字符额度。

        Args: messages。
        """
        if self.remaining is not None:
            return self.remaining(messages, self.schemas)
        used = len(json.dumps(self.schemas, ensure_ascii=False)) + sum(
            sized(one) for one in messages
        )
        return self.max_context - used

    def can_offer(self, messages: Sequence[BaseMessage]) -> bool:
        """判断当前预算是否允许继续向模型提供工具。

        Args: messages。
        """
        return (
            self.remaining is not None
            or self.max_context <= 0
            or self._left(messages) > MIN_TOOL_RESULT_CHARS
        )

    def check_batch(self, messages: Sequence[BaseMessage], count: int) -> None:
        """校验本批工具调用是否满足最低结果预算要求。

        Args: messages, count。
        """
        if self.remaining is not None and self._left(messages) < count * (
            MIN_TOOL_RESULT_CHARS + MESSAGE_FRAME_CHARS
        ):
            raise ToolBatchTooLarge(
                "本批工具调用超过结果预算，尚未执行；请减少并行调用数量"
            )

    def share(self, messages: Sequence[BaseMessage], count: int) -> int:
        """计算本批剩余单个工具结果可分配的字符上限。

        Args: messages, count。
        """
        if self.remaining is None and self.max_context <= 0:
            return self.max_result
        left = self._left(messages)
        if self.remaining is not None:
            left = left // count - MESSAGE_FRAME_CHARS
            if left < MIN_TOOL_RESULT_CHARS:
                raise ToolBatchTooLarge(
                    "剩余工具结果预算不足；未继续执行本批的后续调用"
                )
        return max(MIN_TOOL_RESULT_CHARS, min(self.max_result, left))
