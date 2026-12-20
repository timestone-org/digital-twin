"""公式引擎的值语义定义，涵盖空值判断、数值转换与布尔真值口径。"""

import math

from platform_server.apps.dataset.formula.errors import FormulaError


def is_blank(value: object) -> bool:
    """判断值在公式语义下是否为空。

    Args: value。
    """
    if value is None:
        return True
    return isinstance(value, str) and not value.strip()


def to_number(value: object, *, where: str = "运算") -> float | None:
    """将输入值转换为有限浮点数，空值与非有限值返回空值。

    Args: value, where（报错上下文名称）。
    """
    if value is None:
        return None
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return _finite_or_blank(value, where=where)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        return _from_text(text, original=value, where=where)
    raise FormulaError(f"{where}遇到不支持的值类型 {type(value).__name__}")


def truthy(value: object) -> bool | None:
    """按公式语义判断值的真假，空值返回空值。

    Args: value。
    """
    if is_blank(value):
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        return _text_truthy(value)
    return bool(value)


def finite(value: float) -> float | None:
    """过滤非有限数值，非有限时返回空值。

    Args: value。
    """
    return None if math.isnan(value) or math.isinf(value) else value


def finite_constant(value: object) -> object:
    """校验公式中的数值常量是否可有限表示。

    Args: value。
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return value
    if _finite_or_blank(value, where="公式") is None:
        raise FormulaError("公式里的数值超出可表示范围")
    return value


def numbers_of(values: list[object], where: str) -> list[float]:
    """将值列表转换为有限浮点数列表并跳过空值。

    Args: values, where。
    """
    found: list[float] = []
    for item in values:
        number = to_number(item, where=where)
        if number is not None:
            found.append(number)
    return found


def _finite_or_blank(value: float, *, where: str) -> float | None:
    """将数值转为有限浮点数，非有限返回空值，溢出时报错。

    Args: value, where。
    """
    try:
        number = float(value)
    except OverflowError as error:
        raise FormulaError(f"{where}遇到超出可表示范围的数值") from error
    return finite(number)


def _from_text(text: str, *, original: str, where: str) -> float | None:
    """将非空去空白文本解析为有限浮点数。

    Args: text, original, where。
    """
    try:
        number = float(text)
    except ValueError as error:
        raise FormulaError(f"{where}遇到非数字值 '{original}'") from error
    except OverflowError as error:
        raise FormulaError(f"{where}遇到超出可表示范围的数值") from error
    return finite(number)


def _text_truthy(value: str) -> bool | None:
    """判断文本值的布尔真假，非数值文本视为真。

    Args: value。
    """
    try:
        number = float(value.strip())
    except (ValueError, OverflowError):
        return True
    return None if finite(number) is None else number != 0
