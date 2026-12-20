"""定义技能包的已校验清单与宿主集成声明。"""

from dataclasses import dataclass, field
from pathlib import Path


class SkillInstructionsMissing(ValueError):
    """技能缺少可用指令正文时抛出的异常。"""


@dataclass(frozen=True)
class SkillManifest:
    """表示单个已校验技能的元数据、正文与资源清单。"""

    name: str
    title: str
    summary: str
    surface_kinds: tuple[str, ...]
    required_codes: tuple[str, ...] = ()
    server_tools: tuple[str, ...] = ()
    client_tools: tuple[str, ...] = ()
    directory: Path = field(default_factory=Path)
    body: str = ""
    compatibility: str = ""
    resources: tuple[str, ...] = ()

    def instructions(self) -> str:
        """返回技能的可用指令正文。"""
        if not self.body:
            raise SkillInstructionsMissing(f"{self.name} 缺少指令正文")
        return self.body
