"""定义反思反馈检验的结论类型、结果对象与检验器协议。"""

from dataclasses import dataclass
from typing import Literal, Protocol, runtime_checkable

from llmcore.turn.types import TurnStep

# 单步检验的三档结论
Verdict = Literal["ok", "warn", "failed"]


@dataclass(frozen=True)
class Finding:
    """表示单步检验产出的只读结论。"""

    verdict: Verdict
    message: str


@runtime_checkable
class Verifier(Protocol):
    """定义只读步骤检验器的协议。"""

    @property
    def name(self) -> str:
        """返回检验器在注册表中的名称。"""
        ...

    def applies(self, step: TurnStep) -> bool:
        """判断当前步骤是否需要由该检验器检验。

        Args: step。
        """
        ...

    async def check(self, step: TurnStep) -> Finding:
        """对适用的步骤执行一次检验并返回结论。

        Args: step。
        """
        ...
