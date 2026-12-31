"""提供基础数学计算、舍入、取余与夹取函数实现。"""

import math
from decimal import ROUND_HALF_UP, Context, Decimal

from platform_server.apps.dataset.formula.functions.wrappers import (
    ScalarImpl,
    binary,
    ternary,
    unary,
)
from platform_server.apps.dataset.formula.values import finite, to_number


def _round(args: list[object]) -> object:
    """将数值四舍五入到指定小数位。

    Args: args。
    """
    value = to_number(args[0], where="ROUND")
    if value is None:
        return None
    if len(args) <= 1:
        return _round_decimal(value, 0)
    digits = to_number(args[1], where="ROUND 的小数位")
    if digits is None:
        return None
    return _round_decimal(value, int(digits))


def _round_decimal(value: float, places: int) -> float | None:
    """按指定小数位对数值执行四舍五入。

    Args: value, places。
    """
    decimal = Decimal(str(value))
    precision = len(decimal.as_tuple().digits)
    target = -places
    if value == 0 or target <= decimal.adjusted() + 1 - precision:
        return value
    if target > decimal.adjusted() + 1:
        return math.copysign(0.0, value)
    quantum = Decimal((0, (1,), target))
    rounded = decimal.quantize(
        quantum, rounding=ROUND_HALF_UP, context=Context(prec=precision + 1)
    )
    return finite(float(rounded))


def _sign(value: float) -> float:
    """返回数值的符号值。

    Args: value。
    """
    return 0.0 if value == 0 else math.copysign(1.0, value)


MATH_IMPL: dict[str, ScalarImpl] = {  # 基础数学函数实现映射
    "ABS": unary("ABS", math.fabs),
    "CEIL": unary("CEIL", lambda value: float(math.ceil(value))),
    "FLOOR": unary("FLOOR", lambda value: float(math.floor(value))),
    "TRUNC": unary("TRUNC", lambda value: float(math.trunc(value))),
    "SQRT": unary("SQRT", math.sqrt),
    "POW": binary("POW", math.pow),
    "SIGN": unary("SIGN", _sign),
    "MOD": binary("MOD", lambda value, divisor: value % divisor),
    "CLAMP": ternary(
        "CLAMP", lambda value, low, high: max(low, min(high, value))
    ),
    "HYPOT": binary("HYPOT", math.hypot),
    "ROUND": _round,
}
