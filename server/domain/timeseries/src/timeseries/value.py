"""归档两列 `value_num` / `value_text` 的编解码——写侧与读侧的唯一真源。

两列的分工与「布尔量为什么进数值列」见 docs/COLLECT_DESIGN.md §3。
"""

import json
import math
import re
from typing import Final

MAX_EXACT_INTEGER: Final[int] = 1 << 53  # 精确整数上界
# 孤立代理字符
_SURROGATE_RE: Final[re.Pattern[str]] = re.compile(r"[\ud800-\udfff]")
_REPLACEMENT_CHAR: Final[str] = "\ufffd"  # 替换字符


def split_value(value: object) -> tuple[float | None, str | None]:
    """把采集值拆成归档表的 (value_num, value_text)。

    Args: value。
    """
    if isinstance(value, bool):
        return (1.0 if value else 0.0), None
    if value is None:
        return None, None
    if isinstance(value, int):
        return _int_columns(value)
    if isinstance(value, float):
        return _float_columns(value)
    return None, _encode_text(value)


def _int_columns(value: int) -> tuple[float | None, str | None]:
    """转换整数为两列取值，超出精确范围时落文本列保真。

    Args: value。
    """
    if abs(value) > MAX_EXACT_INTEGER:
        return None, _encode_text(value)
    return float(value), None


def _float_columns(value: float) -> tuple[float | None, str | None]:
    """转换浮点数为两列取值，非有限数按无值处理。

    Args: value。
    """
    if not math.isfinite(value):
        return None, None
    return float(value), None


def _encode_text(value: object) -> str | None:
    """将非数值编码为可存储文本，无法编码时按无值处理。

    Args: value。
    """
    try:
        encoded = json.dumps(
            value, ensure_ascii=False, default=str, allow_nan=False
        )
    except (ValueError, TypeError):
        return None
    return _SURROGATE_RE.sub(_REPLACEMENT_CHAR, encoded)


def read_value(value_num: float | None, value_text: str | None) -> object:
    """把归档表的两列还原为原始值，数值列优先于文本列。

    Args: value_num, value_text。
    """
    if value_num is not None:
        return value_num
    if value_text is None:
        return None
    try:
        decoded: object = json.loads(value_text)
    except json.JSONDecodeError:
        return value_text
    return decoded
