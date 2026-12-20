"""提供将失败步骤转换为失败检验结论的检验器。"""

from dataclasses import dataclass

from llmcore.reflection.ports import Finding
from llmcore.turn.types import TurnStep

# 步骤缺少失败原因时的默认说明
_NO_REASON = "这一步失败了，但没有带回失败原因"


@dataclass(frozen=True)
class ToolFailureVerifier:
    """对失败状态的步骤产出失败检验结论。"""

    @property
    def name(self) -> str:
        """返回检验器在注册表中的名称。"""
        return "tool-failure"

    def applies(self, step: TurnStep) -> bool:
        """判断步骤是否处于失败状态。

        Args: step。
        """
        return step.state == "failed"

    async def check(self, step: TurnStep) -> Finding:
        """生成包含步骤失败原因的检验结论。

        Args: step。
        """
        return Finding(verdict="failed", message=step.error or _NO_REASON)
