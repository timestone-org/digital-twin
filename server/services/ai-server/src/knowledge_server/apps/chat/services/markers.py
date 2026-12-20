"""提供引用角标的编码、提取与历史文本脱敏能力。"""

import re
from collections.abc import Mapping

# 圆圈数字 1–50 对应的连续码位段
_RUNS = ((1, 20, 0x2460), (21, 35, 0x3251), (36, 50, 0x32B1))

MAX_CIRCLED = 50  # 圆圈数字角标支持的最大编号

# 全部圆圈数字角标字符集
_CIRCLED = "".join(
    chr(base + at) for low, high, base in _RUNS for at in range(high - low + 1)
)
_PATTERN = re.compile(rf"[{_CIRCLED}]|\((\d{{1,3}})\)")  # 匹配圆圈或括号数字


def marker_of(number: int) -> str:
    """生成指定序号对应的引用角标文本。

    Args: number。
    """
    for low, high, base in _RUNS:
        if low <= number <= high:
            return chr(base + number - low)
    return f"({number})"


def numbers_in(text: str) -> list[int]:
    """按首次出现顺序提取文本中的引用角标序号。

    Args: text。
    """
    seen: list[int] = []
    for found in _PATTERN.finditer(text):
        number = (
            int(found.group(1))
            if found.group(1)
            else _number_of(found.group(0))
        )
        if number and number not in seen:
            seen.append(number)
    return seen


def _number_of(one: str) -> int:
    """将单个圆圈数字角标还原为对应序号。

    Args: one。
    """
    point = ord(one)
    for low, high, base in _RUNS:
        at = point - base
        if 0 <= at <= high - low:
            return low + at
    return 0


_ASCII_IDENTIFIER = re.compile(r"[A-Za-z0-9_]")  # 匹配 ASCII 标识字符


def historical_text(text: str, references: Mapping[int, str]) -> str:
    """保留历史依据的块身份并移除可被误认为本轮角标的记号。

    Args: text, references。
    """

    def substitute(found: re.Match[str]) -> str:
        """替换匹配到的历史角标为对应的块标识或无害文本。

        Args: found。
        """
        raw = found.group(1)
        number = int(raw) if raw else _number_of(found.group(0))
        chunk_id = references.get(number)
        if raw:
            prefix = text[max(0, found.start() - 1) : found.start()]
            if _ASCII_IDENTIFIER.fullmatch(prefix):
                return found.group(0)
            if number <= MAX_CIRCLED and marker_of(number) in text:
                return found.group(0)
        if chunk_id is not None:
            return f"（历史资料块 {chunk_id}）"
        return found.group(0) if raw else f"（{number}）"

    return _PATTERN.sub(substitute, text)
