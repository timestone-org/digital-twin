"""归档两列 `value_num` / `value_text` 的编解码——写侧与读侧的唯一真源。

两列的分工与「布尔量为什么进数值列」见 docs/COLLECT_DESIGN.md §3。
"""

import json
import math
import re
from typing import Final

MAX_EXACT_INTEGER: Final[int] = 1 << 53  # float64 连续精确整数上界（2^53）
_SURROGATE_RE: Final[re.Pattern[str]] = re.compile(r"[\ud800-\udfff]")
_REPLACEMENT_CHAR: Final[str] = "\ufffd"


def split_value(value: object) -> tuple[float | None, str | None]:
    """把一个采集值拆成归档表的 (value_num, value_text)。

    Args: value。
    """
    # ⚠ bool 是 int 的子类，先判它，1.0/0.0 才是本包钉死的口径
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
    """整数的两列取值：float64 精确范围内进数值列，超出改落文本列保真。

    Args: value。
    """
    # ⚠ 超出 ±2^53 的整数转 float 会静默丢低位；落文本列同时防溢出并保精确往返
    if abs(value) > MAX_EXACT_INTEGER:
        return None, _encode_text(value)
    return float(value), None


def _float_columns(value: float) -> tuple[float | None, str | None]:
    """浮点数的两列取值：有限数进数值列，NaN/±Inf 当无值。

    Args: value。
    """
    if not math.isfinite(value):
        # ⚠ NaN/±Inf 一律当无值，只留时刻与质量位。进了 value_num 有两条后果：
        # 读侧序列化是 allow_nan=False，凡窗口内含该行的历史请求整个 500；
        # 且一个 NaN 会把它所在的聚合桶整桶算成 NaN。
        # ⚠ 也不能改落文本列——json 写出 NaN 字面量，读回来还是 nan，只换了列
        return None, None
    return float(value), None


def _encode_text(value: object) -> str | None:
    """非数值落文本列；编不出合法 JSON 就当无值，并净化非法代理字符。

    Args: value。
    """
    try:
        encoded = json.dumps(
            value, ensure_ascii=False, default=str, allow_nan=False
        )
    except (ValueError, TypeError):
        # ⚠ allow_nan=False 是必须的：容器里嵌的 NaN/Inf 会被写成 `Infinity`
        # 这类**不合法 JSON**。Python 自己 loads 得回来所以往返看着是对的，
        # 但 SQL 里 value_text::jsonb 与任何非 Python 读者都会当场炸
        return None
    # ⚠ 孤立 UTF-16 代理字符会过 json.dumps，
    # 写 UTF-8 文本列时抛 UnicodeEncodeError 并卡死归档流
    return _SURROGATE_RE.sub(_REPLACEMENT_CHAR, encoded)


def read_value(value_num: float | None, value_text: str | None) -> object:
    """把归档表的两列读回一个值：value_num 优先，其次解 value_text。

    Args: value_num, value_text。
    """
    # ⚠ 判 None 而不是判真假：0.0 是合法读数，判真假会让它掉进文本分支
    if value_num is not None:
        return value_num
    if value_text is None:
        return None
    try:
        decoded: object = json.loads(value_text)
    except json.JSONDecodeError:
        return value_text
    return decoded
