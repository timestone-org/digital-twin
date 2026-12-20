"""定义工具对外规格及参数 schema 构造辅助函数。"""

from dataclasses import dataclass
from typing import Any, Literal

ToolSide = Literal["server", "client"]


@dataclass(frozen=True)
class ToolSpec:
    """描述单个工具的名称、参数、执行侧与独占属性。"""

    name: str
    description: str
    # 参数的 JSON Schema 对象定义
    parameters: dict[str, Any]
    runs_on: ToolSide
    # 是否要求同批中独占执行
    is_exclusive: bool = False


def openai_schema(spec: ToolSpec) -> dict[str, Any]:
    """将工具规格转换为 OpenAI 兼容的函数声明。

    Args: spec。
    """
    return {
        "type": "function",
        "function": {
            "name": spec.name,
            "description": spec.description,
            "parameters": spec.parameters,
        },
    }


def object_schema(
    properties: dict[str, Any], required: list[str]
) -> dict[str, Any]:
    """构造工具参数对象 schema。

    Args: properties, required。
    """
    return {
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": False,
    }


def string_schema(description: str) -> dict[str, Any]:
    """构造字符串参数 schema。

    Args: description。
    """
    return {"type": "string", "description": description}


def integer_schema(description: str) -> dict[str, Any]:
    """构造整数参数 schema。

    Args: description。
    """
    return {"type": "integer", "description": description}


def string_array_schema(description: str, item: str) -> dict[str, Any]:
    """构造字符串数组参数 schema。

    Args: description, item。
    """
    return {
        "type": "array",
        "description": description,
        "items": {"type": "string", "description": item},
    }
