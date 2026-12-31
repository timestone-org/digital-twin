"""全部工具静态规格表及按名称查询入口。"""

from ai_assistant.apps.chat.services.tools.registry import all_specs
from llmcore.tools.shapes import ToolSpec

TOOL_SPECS: tuple[ToolSpec, ...] = all_specs()  # 全部工具静态规格


def spec_of(name: str) -> ToolSpec | None:
    """按名称查找工具规格。Args: name。"""
    return next((spec for spec in TOOL_SPECS if spec.name == name), None)


def specs_named(names: tuple[str, ...]) -> tuple[ToolSpec, ...]:
    """按名称批量获取工具规格，忽略未知名称。Args: names。"""
    found = (spec_of(name) for name in names)
    return tuple(spec for spec in found if spec is not None)
