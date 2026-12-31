"""提供聊天技能清单的对外展示转换能力。"""

from ai_assistant.apps.chat.schemas.capability import SkillOut
from ai_assistant.apps.chat.skills import (
    SkillCatalog,
    SkillManifest,
    list_skills,
)


def skill_catalog(catalog: SkillCatalog | None = None) -> list[SkillOut]:
    """返回按名称排序的已安装技能展示列表。

    Args: catalog。
    """
    return _present_all(catalog.skills if catalog else list_skills())


def _present_all(skills: tuple[SkillManifest, ...]) -> list[SkillOut]:
    """将技能清单集合按名称排序并转换为对外输出列表。

    Args: skills。
    """
    return [
        _present(skill) for skill in sorted(skills, key=lambda one: one.name)
    ]


def _present(skill: SkillManifest) -> SkillOut:
    """将单个技能清单转换为对外输出对象。

    Args: skill。
    """
    return SkillOut(
        name=skill.name,
        title=skill.title,
        summary=skill.summary,
        surface_kinds=list(skill.surface_kinds),
        required_codes=list(skill.required_codes),
    )
