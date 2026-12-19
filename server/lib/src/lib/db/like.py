"""SQL LIKE/ILIKE 模式字面量转义，避免用户输入中的通配符被解释。"""

LIKE_ESCAPE = "\\"
_WILDCARDS = frozenset({"%", "_"})


def escape_like(text: str, *, escape: str = LIKE_ESCAPE) -> str:
    """转义 LIKE/ILIKE 字面量中的转义符与通配符（%、_）。

    Args: text, escape。
    """
    if len(escape) != 1 or escape in _WILDCARDS:
        raise ValueError("LIKE 转义符必须为非通配符单字符")
    return (
        text.replace(escape, escape + escape)
        .replace("%", escape + "%")
        .replace("_", escape + "_")
    )
