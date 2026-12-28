"""提供大屏配置 JSON 结构中字典列表提取的共享纯函数工具。"""

from __future__ import annotations

from typing import Any, cast

__all__ = ["dict_items"]


def dict_items(raw: object) -> list[dict[str, Any]]:
    """提取列表中的全部字典元素并过滤非对象项。

    Args: raw。
    """
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]
