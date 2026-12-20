"""提供弧度制三角函数、双曲函数及角度转换函数实现。"""

import math

from platform_server.apps.dataset.formula.functions.wrappers import (
    ScalarImpl,
    binary,
    unary,
)

TRIG_IMPL: dict[str, ScalarImpl] = {  # 三角与双曲函数实现映射
    "SIN": unary("SIN", math.sin),
    "COS": unary("COS", math.cos),
    "TAN": unary("TAN", math.tan),
    "ASIN": unary("ASIN", math.asin),
    "ACOS": unary("ACOS", math.acos),
    "ATAN": unary("ATAN", math.atan),
    "ATAN2": binary("ATAN2", math.atan2),
    "SINH": unary("SINH", math.sinh),
    "COSH": unary("COSH", math.cosh),
    "TANH": unary("TANH", math.tanh),
    "DEGREES": unary("DEGREES", math.degrees),
    "RADIANS": unary("RADIANS", math.radians),
}
