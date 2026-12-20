"""导出回合 SSE 输出事件的声明与规格类型。"""

from llmcore.output.events import EVENT_NAMES, EVENT_SPECS
from llmcore.output.ports import EventSpec

__all__ = [
    "EVENT_NAMES",
    "EVENT_SPECS",
    "EventSpec",
]
