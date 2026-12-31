"""将执行步骤的入参与产出转换为受限长度的展示预览。"""

import json
from typing import Any

MAX_VALUE_CHARS = 200  # 单个入参值最大字符数
MAX_KEYS = 20  # 单步最多展示的入参键数
MAX_OUTPUT_CHARS = 1_500  # 产出预览最大字符数

_ELLIPSIS = "…"  # 截断与省略标记


def input_preview(given: dict[str, Any] | None) -> dict[str, str] | None:
    """将步骤入参转换为平铺的字符串预览表；无入参时返回 None。

    Args: given。
    """
    if not given:
        return None
    flat: dict[str, str] = {}
    for key, value in list(given.items())[:MAX_KEYS]:
        flat[str(key)] = _clamped(_as_text(value), MAX_VALUE_CHARS)
    if len(given) > MAX_KEYS:
        flat[_ELLIPSIS] = f"另有 {len(given) - MAX_KEYS} 项未摊开"
    return flat


def output_preview(given: dict[str, Any] | None) -> str | None:
    """将步骤产出转换为受限长度的文本预览；无产出时返回 None。

    Args: given。
    """
    if not given:
        return None
    body = given.get("body")
    text = body if isinstance(body, str) else _as_text(given)
    return _clamped(text, MAX_OUTPUT_CHARS)


def _as_text(value: object) -> str:
    """将任意值转换为文本表示。

    Args: value。
    """
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, default=str)


def _clamped(text: str, limit: int) -> str:
    """将文本截断至指定上限并附加截断说明。

    Args: text, limit。
    """
    if len(text) <= limit:
        return text
    return f"{text[:limit]}{_ELLIPSIS}（共 {len(text)} 字，已截断）"
