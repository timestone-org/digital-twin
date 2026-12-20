"""提供本轮意图收窄相关的统一导出入口。"""

from ai_assistant.apps.chat.services.intent.gates import GATES, PermissionGate
from ai_assistant.apps.chat.services.intent.registry import narrow_all
from ai_assistant.apps.chat.services.intent.select import allowed_for, specs_for
from llmcore.intent.ports import (
    Allowed,
    Gate,
    TurnContext,
)

__all__ = [
    "GATES",
    "Allowed",
    "Gate",
    "PermissionGate",
    "TurnContext",
    "allowed_for",
    "narrow_all",
    "specs_for",
]
