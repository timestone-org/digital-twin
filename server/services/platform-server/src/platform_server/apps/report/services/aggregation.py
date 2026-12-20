"""报告标量聚合与输出格式化。"""

from collections.abc import Sequence
from decimal import Decimal, InvalidOperation
from typing import Literal

from platform_server.apps.report.schemas.common import Aggregation
from platform_server.apps.report.schemas.preview import MetricValue

# 十进制指数绝对值上限。
MAX_DECIMAL_EXPONENT = 100


def _within_exponent(number: Decimal) -> bool:
    """判断十进制数是否有限且在指数范围内。Args: number。"""
    return number.is_finite() and (
        number.is_zero() or abs(number.adjusted()) <= MAX_DECIMAL_EXPONENT
    )


def decimal_value(value: object) -> Decimal | None:
    """收敛一个有限且量级有界的十进制数。Args: value。"""
    if value is None:
        return None
    if isinstance(value, bool):
        return Decimal(int(value))
    try:
        number = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    return number if _within_exponent(number) else None


def _plain_decimal(number: Decimal) -> str:
    """返回不含科学计数法与负零的定点文本。Args: number。"""
    clean = Decimal(0) if number.is_zero() else number
    return format(clean, "f")


def wire_value(value: object) -> str | bool | None:
    """将值转换为接口输出表示，未知值保持为空。Args: value。"""
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, (int, float, Decimal)):
        number = decimal_value(value)
        return _plain_decimal(number) if number is not None else None
    return str(value)


def aggregate(values: Sequence[object], mode: Aggregation) -> object:
    """按模式归并一列取值，缺失值不补零。Args: values, mode。"""
    present = [value for value in values if value is not None]
    if mode == "count":
        return len(present)
    if not present:
        return None
    if mode == "first":
        return present[0]
    if mode == "last":
        return present[-1]
    numbers = [
        number
        for value in present
        if (number := decimal_value(value)) is not None
    ]
    if not numbers:
        return None
    return _aggregate_numbers(numbers, mode)


def _aggregate_numbers(
    numbers: list[Decimal], mode: Aggregation
) -> Decimal | None:
    """对数值序列执行指定的聚合运算。Args: numbers, mode。"""
    try:
        if mode == "delta":
            result = numbers[-1] - numbers[0] if len(numbers) > 1 else None
        elif mode == "min":
            result = min(numbers)
        elif mode == "max":
            result = max(numbers)
        else:
            total = sum(numbers, Decimal(0))
            result = total / len(numbers) if mode == "avg" else total
    except ArithmeticError:
        return None
    if result is None or not _within_exponent(result):
        return None
    return result


def format_number(value: object, precision: int = 2, unit: str = "") -> str:
    """格式化文档数字，缺失时显示占位符。Args: value, precision, unit。"""
    if value is None:
        return "—"
    number = decimal_value(value)
    text = str(value) if number is None else _fixed(number, precision)
    return f"{text}{unit}"


def _fixed(number: Decimal, precision: int) -> str:
    """按指定小数位格式化定点文本。Args: number, precision。"""
    text = f"{number:.{max(0, min(12, precision))}f}"
    return text.removeprefix("-") if Decimal(text).is_zero() else text


def format_value(
    value: object, kind: str, precision: int | None = 2, unit: str = ""
) -> str:
    """按值类型格式化展示文本。Args: value, kind, precision, unit。"""
    if value is None:
        return "—"
    if kind == "number":
        if precision is None:
            number = decimal_value(value)
            text = str(value) if number is None else _plain_decimal(number)
            return f"{text}{unit}"
        return format_number(value, precision, unit)
    if kind == "boolean" or (kind == "bool" and isinstance(value, bool)):
        return "true" if value is True else "false"
    return str(value)


def value_kind(value: object) -> Literal["number", "text", "boolean", "empty"]:
    """识别值的输出类别。Args: value。"""
    if value is None:
        return "empty"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float, Decimal)):
        return "number"
    return "text"


def formula_values(metrics: Sequence[MetricValue]) -> dict[str, object]:
    """将指标列表转换为供公式求值的字典。Args: metrics。"""
    values: dict[str, object] = {}
    for metric in metrics:
        number = decimal_value(metric.value)
        values[metric.name] = (
            number
            if metric.value_kind == "number" and number is not None
            else metric.value
        )
    return values
