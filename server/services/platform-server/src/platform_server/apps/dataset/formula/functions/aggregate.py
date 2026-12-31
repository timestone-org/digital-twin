"""提供面向多值实参的标量聚合与统计函数实现。"""

import math

from platform_server.apps.dataset.formula.functions.wrappers import (
    ScalarImpl,
    aggregate,
)
from platform_server.apps.dataset.formula.values import finite, numbers_of

_MIN_SAMPLE_SIZE = 2  # 样本方差所需最小样本数


def _median(args: list[object]) -> object:
    """计算传入数值的中位数。

    Args: args。
    """
    numbers = sorted(numbers_of(args, "MEDIAN"))
    if not numbers:
        return None
    middle = len(numbers) // 2
    if len(numbers) % 2:
        return numbers[middle]
    return finite((numbers[middle - 1] + numbers[middle]) / 2)


def _variance(name: str, *, is_sample: bool) -> ScalarImpl:
    """构造样本或总体方差函数。

    Args: name, is_sample（是否按样本方差口径计算）。
    """

    def compute(args: list[object]) -> object:
        """计算传入数值的方差。

        Args: args。
        """
        numbers = numbers_of(args, name)
        size = len(numbers)
        if size == 0 or (is_sample and size < _MIN_SAMPLE_SIZE):
            return None
        mean = sum(numbers) / size
        try:
            squares = sum((value - mean) ** 2 for value in numbers)
        except OverflowError:
            return None
        return finite(squares / (size - 1 if is_sample else size))

    return compute


def _stdev(args: list[object]) -> object:
    """计算传入数值的样本标准差。

    Args: args。
    """
    variance = _variance("STDEV", is_sample=True)(args)
    if not isinstance(variance, float):
        return None
    return finite(math.sqrt(variance))


AGGREGATE_IMPL: dict[str, ScalarImpl] = {  # 标量聚合与统计函数实现映射
    "MIN": aggregate("MIN", min),
    "MAX": aggregate("MAX", max),
    "SUM": aggregate("SUM", sum),
    "AVG": aggregate("AVG", lambda values: sum(values) / len(values)),
    "MEDIAN": _median,
    "STDEV": _stdev,
    "VAR": _variance("VAR", is_sample=True),
    "VARP": _variance("VARP", is_sample=False),
}
