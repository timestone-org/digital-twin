"""助手技能与配套资源的读取接口导出。"""

from llmcore.skills.loader import (
    MAX_RESOURCE_BYTES,
    MAX_RESOURCE_FILES,
    MAX_SKILL_BYTES,
    MAX_SKILL_CHARS,
    read_resource,
    read_skill,
    read_text,
    resource_names,
)

__all__ = [
    "MAX_RESOURCE_BYTES",
    "MAX_RESOURCE_FILES",
    "MAX_SKILL_BYTES",
    "MAX_SKILL_CHARS",
    "read_resource",
    "read_skill",
    "read_text",
    "resource_names",
]
