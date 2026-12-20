"""定义单轮工具与技能可见性收窄的扩展点数据结构与协议。"""

from dataclasses import dataclass, replace
from typing import Protocol, runtime_checkable


@dataclass(frozen=True)
class TurnContext:
    """单轮可见性收窄判定所需的上下文信息。"""

    surface_kind: str
    # 客户端上报的工具列表
    client_tools: tuple[str, ...] | None
    # 调用方持有的权限码集合
    codes: frozenset[str] | None = None


@dataclass(frozen=True)
class Allowed:
    """单轮允许出现的工具与技能集合。"""

    tools: frozenset[str]
    skills: frozenset[str]

    def keep_tools(self, names: frozenset[str]) -> "Allowed":
        """保留指定工具集合。

        Args: names。
        """
        return replace(self, tools=self.tools & names)

    def keep_skills(self, names: frozenset[str]) -> "Allowed":
        """保留指定技能集合。

        Args: names。
        """
        return replace(self, skills=self.skills & names)


@runtime_checkable
class Gate(Protocol):
    """单轮工具与技能可见性收窄规则协议。"""

    @property
    def name(self) -> str:
        """收窄规则的注册名称。"""
        ...

    def narrow(self, context: TurnContext, allowed: Allowed) -> Allowed:
        """按当前上下文收窄允许的工具与技能集合。

        Args: context, allowed。
        """
        ...
