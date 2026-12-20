"""提供按顺序执行多条可见性收窄规则的入口函数。"""

from llmcore.intent.ports import Allowed, Gate, TurnContext


def narrow_all(
    context: TurnContext, allowed: Allowed, gates: tuple[Gate, ...]
) -> Allowed:
    """按注册顺序依次执行可见性收窄规则。

    Args: context, allowed, gates。
    """
    for gate in gates:
        allowed = gate.narrow(context, allowed)
    return allowed
