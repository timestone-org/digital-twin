"""提供按调用者权限码收窄可见技能的规则。"""

from dataclasses import dataclass

from ai_assistant.apps.chat.skills import SkillManifest, find_skill
from llmcore.intent.ports import Allowed, TurnContext


@dataclass(frozen=True)
class PermissionGate:
    """按调用者持有的权限码过滤可见技能。"""

    skills: tuple[SkillManifest, ...] = ()

    @property
    def name(self) -> str:
        """返回该收窄规则的名称。"""
        return "permission"

    def narrow(self, context: TurnContext, allowed: Allowed) -> Allowed:
        """按调用者权限码收窄允许使用的技能集合。

        Args: context, allowed。
        """
        held = context.codes
        if held is None:
            return allowed
        return allowed.keep_skills(
            frozenset(
                name
                for name in allowed.skills
                if _is_held(self._find(name), held)
            )
        )

    def _find(self, name: str) -> SkillManifest | None:
        """按名称查找对应的技能清单。Args: name。"""
        found = next((one for one in self.skills if one.name == name), None)
        return found if found is not None else find_skill(name)


def _is_held(skill: SkillManifest | None, held: frozenset[str]) -> bool:
    """判断调用者是否持有技能所需的全部权限码。

    Args: skill, held。
    """
    if skill is None:
        return True
    return frozenset(skill.required_codes) <= held
