"""定义意图收窄规则的默认集合与按技能构建入口。"""

from ai_assistant.apps.chat.services.intent.gates.permission import (
    PermissionGate,
)
from ai_assistant.apps.chat.skills import SkillManifest
from llmcore.intent.ports import Gate


def gates_for(skills: tuple[SkillManifest, ...]) -> tuple[Gate, ...]:
    """构建指定技能集合对应的收窄规则。Args: skills。"""
    return (PermissionGate(skills=skills),)


GATES: tuple[Gate, ...] = gates_for(())  # 默认意图收窄规则集合

__all__ = ["GATES", "PermissionGate", "gates_for"]
