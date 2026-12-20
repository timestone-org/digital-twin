"""提供松散 JSON 值的字典、列表与文本类型窄化辅助函数。"""

from typing import Any, cast


def as_dict(raw: Any) -> dict[str, Any]:
    """将值窄化为字典，非字典时返回空字典。Args: raw。"""
    return cast("dict[str, Any]", raw) if isinstance(raw, dict) else {}


def as_list(raw: Any) -> list[Any]:
    """将值窄化为列表，非列表时返回空列表。Args: raw。"""
    return cast("list[Any]", raw) if isinstance(raw, list) else []


def as_texts(raw: Any) -> list[str]:
    """将列表值转换为字符串列表。Args: raw。"""
    return [str(item) for item in as_list(raw)]


def as_text(raw: Any) -> str:
    """将值转换为文本，空值时返回空串。Args: raw。"""
    return "" if raw is None else str(raw)
