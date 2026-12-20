"""提供对数与指数相关标量函数实现。"""

import math

from platform_server.apps.dataset.formula.functions.wrappers import (
    ScalarImpl,
    unary,
)
from platform_server.apps.dataset.formula.values import finite, to_number


def _log(args: list[object]) -> object:
    """计算自然对数或指定底数的对数。

    Args: args。
    """
    value = to_number(args[0], where="LOG")
    if value is None or value <= 0:
        return None
    if len(args) == 1:
        return finite(math.log(value))
    base = to_number(args[1], where="LOG 的底数")
    if base is None or base <= 0 or base == 1:
        return None
    try:
        return finite(math.log(value, base))
    except (ValueError, OverflowError, ZeroDivisionError):
        return None


EXPLOG_IMPL: dict[str, ScalarImpl] = {  # 对数与指数函数实现映射
    "LN": unary("LN", math.log),
    "LOG10": unary("LOG10", math.log10),
    "LOG2": unary("LOG2", math.log2),
    "EXP": unary("EXP", math.exp),
    "LOG": _log,
}
