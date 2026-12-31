"""提供长文本按句读边界切分与窗口容量测算能力。"""

from knowledge_server.apps.knowledge.services.chunking.tokens import estimated

_STOPS = "\n。！？；…!?;"  # 优先断句标点
_WEAK_STOPS = "，、,:："  # 次选断句标点
_MIN_FILL = 0.6  # 断点前最小窗口占比


def fitting_chars(text: str, max_tokens: int) -> int:
    """计算文本开头可容纳在目标 token 上限内的最大字符数。

    Args: text, max_tokens。
    """
    if estimated(text) <= max_tokens:
        return len(text)
    low, high = 1, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        if estimated(text[:middle]) <= max_tokens:
            low = middle
        else:
            high = middle - 1
    return low


def _cut_at(piece: str, marks: str, floor: int) -> int:
    """查找切片中满足最小位置要求的最后一个指定标点后切分位。

    Args: piece, marks, floor。
    """
    for at in range(len(piece) - 1, floor - 1, -1):
        if piece[at] in marks:
            return at + 1
    return 0


def sized_pieces(text: str, max_tokens: int) -> list[str]:
    """将文本切分为不超过 token 上限的非空片段。

    Args: text, max_tokens。
    """
    made: list[str] = []
    rest = text
    while estimated(rest) > max_tokens:
        span = fitting_chars(rest, max_tokens)
        head = rest[:span]
        floor = int(span * _MIN_FILL)
        at = _cut_at(head, _STOPS, floor) or _cut_at(head, _WEAK_STOPS, floor)
        made.append(head[: at or span])
        rest = rest[at or span :]
    made.append(rest)
    return [one for one in made if one.strip()]
