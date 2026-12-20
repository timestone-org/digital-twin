"""登记并导出聊天反思阶段启用的步骤检验器（ADR-0029）。"""

from llmcore.reflection.ports import Verifier
from llmcore.reflection.verifiers.tool_failure import (
    ToolFailureVerifier,
)

VERIFIERS: tuple[Verifier, ...] = (ToolFailureVerifier(),)  # 已启用检验器列表

__all__ = ["VERIFIERS", "ToolFailureVerifier"]
