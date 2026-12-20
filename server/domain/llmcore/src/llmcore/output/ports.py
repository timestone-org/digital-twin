"""定义回合 SSE 输出事件规格的数据结构。"""

from dataclasses import dataclass

from pydantic import BaseModel


@dataclass(frozen=True)
class EventSpec:
    """描述单个 SSE 事件类型的名称、载荷模型与说明。"""

    name: str
    # 事件载荷模型类型
    payload: type[BaseModel]
    # 事件触发时机说明
    note: str = ""
