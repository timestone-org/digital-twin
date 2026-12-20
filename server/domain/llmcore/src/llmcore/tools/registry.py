"""汇总多路工具来源并提供按名称分派的注册表。"""

from dataclasses import dataclass
from typing import Any

from llmcore.tools.ports import ToolProvider, UnknownTool
from llmcore.tools.shapes import ToolSpec


class DuplicateTool(RuntimeError):
    """表示多个工具来源声明了相同的工具名称。"""


@dataclass(frozen=True)
class ToolRegistry:
    """按注册顺序汇总工具规格并按名称分派执行。"""

    providers: tuple[ToolProvider, ...]
    # 汇总后的工具规格快照
    specs: tuple[ToolSpec, ...]
    # 工具名到所属来源的映射
    owners: dict[str, ToolProvider]

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """按工具名称分派到对应来源执行。

        Args: name, arguments。
        """
        owner = self.owners.get(name)
        if owner is None:
            raise UnknownTool(f"没有这个工具：{name}")
        return await owner.run(name, arguments)

    def specs_of(self, provider: str) -> tuple[ToolSpec, ...]:
        """返回指定来源提供的工具规格。

        Args: provider（来源名称）。
        """
        return tuple(
            spec
            for spec in self.specs
            if self.owners[spec.name].name == provider
        )


def registry_of(providers: tuple[ToolProvider, ...]) -> ToolRegistry:
    """将多路工具来源组装为注册表并检查重名。

    Args: providers（决定工具规格的排列顺序）。
    """
    specs: list[ToolSpec] = []
    owners: dict[str, ToolProvider] = {}
    for provider in providers:
        for spec in provider.specs():
            if spec.name in owners:
                raise DuplicateTool(
                    f"{spec.name} 同时来自 {owners[spec.name].name} "
                    f"与 {provider.name}"
                )
            owners[spec.name] = provider
            specs.append(spec)
    return ToolRegistry(providers=providers, specs=tuple(specs), owners=owners)
