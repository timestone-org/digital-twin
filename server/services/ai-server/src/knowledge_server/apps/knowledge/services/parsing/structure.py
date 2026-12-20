"""各文档解析器共用的标题路径维护与表格行文本格式化工具。"""

MAX_CELL_CHARS = 2_000  # 单个单元格保留的最大字符数


def pushed(
    stack: list[tuple[int, str]], level: int, text: str
) -> list[tuple[int, str]]:
    """按层级更新标题栈，移除同级及更深层级的旧标题。

    Args: stack, level, text。
    """
    kept = [one for one in stack if one[0] < level]
    kept.append((level, text))
    return kept


def path_of(stack: list[tuple[int, str]]) -> tuple[str, ...]:
    """提取标题栈对应的层级路径元组。

    Args: stack。
    """
    return tuple(text for _level, text in stack)


def cell_text(value: object) -> str:
    """规范化单个单元格文本并限制最大长度。

    Args: value。
    """
    if value is None:
        return ""
    return str(value).strip()[:MAX_CELL_CHARS]


def paired(header: list[str], cells: list[str]) -> str:
    """将表头列名与单元格值组合为键值对文本。

    Args: header, cells。
    """
    parts: list[str] = []
    for index, value in enumerate(cells):
        if not value:
            continue
        name = header[index] if index < len(header) else ""
        parts.append(f"{name or f'第{index + 1}列'}={value}")
    return " | ".join(parts)
