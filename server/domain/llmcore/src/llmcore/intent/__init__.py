"""导出意图收窄扩展点接口与顺序执行函数。"""

from llmcore.intent.ports import Allowed, Gate, TurnContext
from llmcore.intent.registry import narrow_all

__all__ = ["Allowed", "Gate", "TurnContext", "narrow_all"]
