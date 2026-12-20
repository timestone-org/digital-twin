"""提供按注册顺序执行步骤检验的入口。"""

from llmcore.reflection.ports import Finding, Verifier
from llmcore.reflection.verifiers import VERIFIERS
from llmcore.turn.types import TurnStep


async def check_step(
    step: TurnStep, verifiers: tuple[Verifier, ...] = VERIFIERS
) -> tuple[Finding, ...]:
    """按注册顺序执行所有适用的步骤检验并返回全部结论。

    Args: step, verifiers。
    """
    return tuple(
        [await one.check(step) for one in verifiers if one.applies(step)]
    )
