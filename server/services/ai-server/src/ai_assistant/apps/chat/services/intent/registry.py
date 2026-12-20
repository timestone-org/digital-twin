"""提供默认意图收窄规则集合的执行入口。"""

from ai_assistant.apps.chat.services.intent.gates import GATES
from llmcore.intent.ports import Allowed, Gate, TurnContext
from llmcore.intent.registry import narrow_all as _narrow_all


def narrow_all(
    context: TurnContext,
    allowed: Allowed,
    gates: tuple[Gate, ...] = GATES,
) -> Allowed:
    """按顺序执行收窄规则并返回收敛后的允许集合。

    Args: context, allowed, gates。
    """
    return _narrow_all(context, allowed, gates)
