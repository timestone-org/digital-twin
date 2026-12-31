"""提供标量数值函数与聚合函数的通用包装器。"""

from collections.abc import Callable

from platform_server.apps.dataset.formula.values import (
    finite,
    numbers_of,
    to_number,
)

ScalarImpl = Callable[[list[object]], object]

_OUT_OF_DOMAIN = (ValueError, OverflowError, ZeroDivisionError)  # 定义域异常


def unary(name: str, function: Callable[[float], float]) -> ScalarImpl:
    """包装一元数值函数为标量函数。

    Args: name, function。
    """

    def compute(args: list[object]) -> object:
        """执行一元数值函数计算。

        Args: args。
        """
        value = to_number(args[0], where=name)
        if value is None:
            return None
        try:
            return finite(function(value))
        except _OUT_OF_DOMAIN:
            return None

    return compute


def binary(name: str, function: Callable[[float, float], float]) -> ScalarImpl:
    """包装二元数值函数为标量函数。

    Args: name, function。
    """

    def compute(args: list[object]) -> object:
        """执行二元数值函数计算。

        Args: args。
        """
        left = to_number(args[0], where=name)
        right = to_number(args[1], where=name)
        if left is None or right is None:
            return None
        try:
            return finite(function(left, right))
        except _OUT_OF_DOMAIN:
            return None

    return compute


def ternary(
    name: str, function: Callable[[float, float, float], float]
) -> ScalarImpl:
    """包装三元数值函数为标量函数。

    Args: name, function。
    """

    def compute(args: list[object]) -> object:
        """执行三元数值函数计算。

        Args: args。
        """
        numbers = [to_number(arg, where=name) for arg in args[:3]]
        if any(number is None for number in numbers):
            return None
        first, second, third = (number or 0.0 for number in numbers)
        try:
            return finite(function(first, second, third))
        except _OUT_OF_DOMAIN:
            return None

    return compute


def aggregate(name: str, reducer: Callable[[list[float]], float]) -> ScalarImpl:
    """包装忽略空值的标量聚合函数。

    Args: name, reducer。
    """

    def compute(args: list[object]) -> object:
        """对有效数值序列执行聚合计算。

        Args: args。
        """
        numbers = numbers_of(args, name)
        return finite(reducer(numbers)) if numbers else None

    return compute
