"""汇总标量函数与惰性逻辑函数的实现注册表。"""

from platform_server.apps.dataset.formula.functions.aggregate import (
    AGGREGATE_IMPL,
)
from platform_server.apps.dataset.formula.functions.arithmetic import MATH_IMPL
from platform_server.apps.dataset.formula.functions.constants import CONST_IMPL
from platform_server.apps.dataset.formula.functions.explog import EXPLOG_IMPL
from platform_server.apps.dataset.formula.functions.logic import (
    LAZY_IMPL,
    LOGIC_IMPL,
    LazyImpl,
    Visit,
    kleene,
)
from platform_server.apps.dataset.formula.functions.trig import TRIG_IMPL
from platform_server.apps.dataset.formula.functions.wrappers import ScalarImpl

SCALAR_IMPL: dict[str, ScalarImpl] = {  # 标量函数名到实现的映射
    **MATH_IMPL,
    **EXPLOG_IMPL,
    **TRIG_IMPL,
    **CONST_IMPL,
    **AGGREGATE_IMPL,
    **LOGIC_IMPL,
}

__all__ = [
    "LAZY_IMPL",
    "SCALAR_IMPL",
    "LazyImpl",
    "ScalarImpl",
    "Visit",
    "kleene",
]
