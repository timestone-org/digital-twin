"""按名称集合筛选工具规格并保持原有顺序。"""

from collections.abc import Iterable

from llmcore.tools.shapes import ToolSpec


def specs_named(
    specs: Iterable[ToolSpec], names: frozenset[str]
) -> tuple[ToolSpec, ...]:
    """筛选名称位于给定集合中的工具规格并保持原序。

    Args: specs, names。
    """
    return tuple(spec for spec in specs if spec.name in names)
