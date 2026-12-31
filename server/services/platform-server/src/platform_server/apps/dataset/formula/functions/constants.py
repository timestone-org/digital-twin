"""提供圆周率与自然常数等零参数学常量函数实现。"""

import math

from platform_server.apps.dataset.formula.functions.wrappers import ScalarImpl

CONST_IMPL: dict[str, ScalarImpl] = {  # 数学常量函数实现映射
    "PI": lambda _args: math.pi,
    "E": lambda _args: math.e,
}
