"""提供 LIKE/ILIKE 模式字面量的通配符转义能力。"""

LIKE_ESCAPE = "\\"  # 默认 LIKE 转义符
_WILDCARDS = frozenset({"%", "_"})  # 通配符集合


def escape_like(text: str, *, escape: str = LIKE_ESCAPE) -> str:
    """转义 LIKE/ILIKE 字面量中的转义符与通配符。

    Args: text, escape。
    """
    if len(escape) != 1 or escape in _WILDCARDS:
        raise ValueError("LIKE 转义符必须为非通配符单字符")
    return (
        text.replace(escape, escape + escape)
        .replace("%", escape + "%")
        .replace("_", escape + "_")
    )
