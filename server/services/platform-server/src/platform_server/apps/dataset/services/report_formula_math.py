"""提供报告公式的十进制数值语义、二元运算与标量函数能力。"""

import ast
import math
from collections.abc import Callable, Iterable
from decimal import (
    ROUND_CEILING,
    ROUND_DOWN,
    ROUND_FLOOR,
    ROUND_HALF_UP,
    Context,
    Decimal,
    DecimalException,
    InvalidOperation,
)

from platform_server.apps.dataset.formula.errors import FormulaError
from platform_server.apps.dataset.formula.functions import SCALAR_IMPL
from platform_server.apps.dataset.formula.values import is_blank

DECIMAL_PRECISION = 28  # 十进制有效位数
GUARD_PRECISION = 32  # 中间计算保护位数
MAX_EXPONENT = 308  # 十进制数量级上限
_MIN_SAMPLE_SIZE = 2  # 样本方差与标准差最小样本数

DecimalScalarHandler = Callable[[Context, list[object]], object]


def decimal_context(precision: int = DECIMAL_PRECISION) -> Context:
    """构造指定精度的十进制计算上下文。

    Args: precision。
    """
    return Context(prec=precision, Emax=MAX_EXPONENT, Emin=-MAX_EXPONENT)


def clean_zero(number: Decimal) -> Decimal:
    """将正负零规范化为无符号零。

    Args: number。
    """
    return Decimal(0) if number.is_zero() else number


def to_decimal(value: object, *, where: str = "运算") -> Decimal | None:
    """将输入值转换为有限十进制数，空或非有限值返回空。

    Args: value, where。
    """
    if value is None:
        return None
    if isinstance(value, bool):
        return Decimal(1) if value else Decimal(0)
    if isinstance(value, (Decimal, int)):
        return _bounded_input(Decimal(value), where=where)
    if isinstance(value, float):
        return (
            None
            if not math.isfinite(value)
            else _bounded_input(Decimal(str(value)), where=where)
        )
    if isinstance(value, str):
        return _from_text(value, where=where)
    raise FormulaError(f"{where}遇到不支持的值类型 {type(value).__name__}")


def finite_decimal_constant(value: object) -> object:
    """将有限数字字面量转换为十进制数并校验数量级边界。

    Args: value。
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise FormulaError("公式里的数值超出可表示范围")
        return Decimal(str(value))
    number = Decimal(value)
    if not number.is_zero() and abs(number.adjusted()) > MAX_EXPONENT:
        raise FormulaError("公式里的数值超出可表示范围")
    return number


def truthy(value: object) -> bool | None:
    """按公式三值语义判断输入值的真假。

    Args: value。
    """
    if is_blank(value):
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (Decimal, int, float)):
        return _number_truthy(value)
    if isinstance(value, str):
        return _text_truthy(value)
    return bool(value)


def kleene(values: Iterable[object], *, should_stop_on: bool) -> bool | None:
    """按三值逻辑归约布尔序列。

    Args: values, should_stop_on。
    """
    has_unknown = False
    for item in values:
        flag = truthy(item)
        if flag is None:
            has_unknown = True
        elif flag is should_stop_on:
            return should_stop_on
    return None if has_unknown else (not should_stop_on)


def apply_binop(
    context: Context, operator: ast.operator, left: Decimal, right: Decimal
) -> Decimal | None:
    """执行十进制二元算术运算，非法或越界结果返回空。

    Args: context, operator, left, right。
    """
    if isinstance(operator, ast.Pow):
        return _power(context, left, right)
    if isinstance(operator, (ast.FloorDiv, ast.Mod)):
        pair = _floor_divmod(context, left, right)
        if pair is None:
            return None
        return pair[0] if isinstance(operator, ast.FloorDiv) else pair[1]
    if isinstance(operator, ast.Div) and right.is_zero():
        return None
    operation = _SIMPLE_BINOP.get(type(operator))
    if operation is None:  # pragma: no cover - 解析期白名单已拦
        raise FormulaError(f"不支持的运算符 {type(operator).__name__}")
    try:
        result = operation(context, left, right)
    except DecimalException:
        return None
    return _checked(context, result)


def call_scalar(context: Context, name: str, args: list[object]) -> object:
    """调用指定名称的报告标量公式函数。

    Args: context, name, args。
    """
    handler = DECIMAL_SCALAR_FUNCS.get(name)
    if handler is not None:
        return handler(context, args)
    if name not in SCALAR_IMPL:  # pragma: no cover - 三张名单由契约测试锁死
        raise FormulaError(f"未实现的函数 {name}")
    converted = [
        float(arg) if isinstance(arg, Decimal) else arg for arg in args
    ]
    result = SCALAR_IMPL[name](converted)
    if isinstance(result, float):
        return _guarded(context, lambda _guard: Decimal(str(result)))
    return result


def _bounded_input(number: Decimal, *, where: str) -> Decimal | None:
    """校验十进制输入数的有限性与数量级范围。

    Args: number, where。
    """
    if not number.is_finite():
        return None
    if number.is_zero():
        return Decimal(0)
    if abs(number.adjusted()) > MAX_EXPONENT:
        raise FormulaError(f"{where}遇到超出可表示范围的数值")
    return number


def _from_text(value: str, *, where: str) -> Decimal | None:
    """将文本解析为有限十进制数，空白文本返回空。

    Args: value, where。
    """
    text = value.strip()
    if not text:
        return None
    try:
        number = Decimal(text)
    except InvalidOperation as error:
        raise FormulaError(f"{where}遇到非数字值 '{value}'") from error
    return _bounded_input(number, where=where)


def _number_truthy(value: Decimal | int | float) -> bool | None:
    """按三值语义判断数值真假。

    Args: value。
    """
    if isinstance(value, Decimal):
        return None if not value.is_finite() else not value.is_zero()
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value != 0


def _text_truthy(value: str) -> bool | None:
    """按三值语义判断文本真假。

    Args: value。
    """
    try:
        number = Decimal(value.strip())
    except InvalidOperation:
        return True
    return None if not number.is_finite() else not number.is_zero()


def _checked(context: Context, number: Decimal) -> Decimal | None:
    """校验运算结果的有限性与指数范围并规范化零值。

    Args: context, number。
    """
    if not number.is_finite():
        return None
    if number.is_zero():
        return Decimal(0)
    if abs(number.adjusted()) > context.Emax:
        return None
    return number


def _guarded(
    context: Context, compute: Callable[[Context], Decimal]
) -> Decimal | None:
    """在保护精度上下文中求值并舍入回目标精度。

    Args: context, compute。
    """
    guard = decimal_context(GUARD_PRECISION)
    try:
        rounded = context.normalize(context.plus(compute(guard)))
    except DecimalException:
        return None
    return _checked(context, rounded)


def _floor_divmod(
    context: Context, left: Decimal, right: Decimal
) -> tuple[Decimal, Decimal] | None:
    """按向下取整口径计算十进制商与余数。

    Args: context, left, right。
    """
    if right.is_zero():
        return None
    try:
        quotient, remainder = context.divmod(left, right)
        if (
            not remainder.is_zero()
            and remainder.is_signed() != right.is_signed()
        ):
            quotient = context.subtract(quotient, Decimal(1))
            remainder = context.add(remainder, right)
    except DecimalException:
        return None
    return clean_zero(quotient), clean_zero(remainder)


def _power(context: Context, left: Decimal, right: Decimal) -> Decimal | None:
    """计算十进制幂运算结果。

    Args: context, left, right。
    """
    if left.is_zero() and right.is_zero():
        return Decimal(1)
    is_integer = right == right.to_integral_value(rounding=ROUND_DOWN)
    if (not is_integer and left < 0) or (left.is_zero() and right < 0):
        return None
    if is_integer:
        try:
            return _checked(context, context.power(left, right))
        except DecimalException:
            return None
    return _guarded(context, lambda guard: guard.power(left, right))


def _unary(
    name: str,
    operation: Callable[[Context, Decimal], Decimal | None],
) -> DecimalScalarHandler:
    """包装单参数十进制数值运算为标量函数处理器。

    Args: name, operation。
    """

    def compute(context: Context, args: list[object]) -> object:
        """转换单参数并执行运算。

        Args: context, args。
        """
        number = to_decimal(args[0], where=name)
        if number is None:
            return None
        return operation(context, number)

    return compute


def _binary(
    name: str,
    operation: Callable[[Context, Decimal, Decimal], Decimal | None],
) -> DecimalScalarHandler:
    """包装双参数十进制数值运算为标量函数处理器。

    Args: name, operation。
    """

    def compute(context: Context, args: list[object]) -> object:
        """转换双参数并执行运算。

        Args: context, args。
        """
        left = to_decimal(args[0], where=name)
        right = to_decimal(args[1], where=name)
        if left is None or right is None:
            return None
        return operation(context, left, right)

    return compute


def _round(context: Context, args: list[object]) -> object:
    """按四舍五入规则舍入到指定小数位数。

    Args: context, args。
    """
    number = to_decimal(args[0], where="ROUND")
    if number is None:
        return None
    if len(args) <= 1:
        places = 0
    else:
        digits = to_decimal(args[1], where="ROUND 的小数位")
        if digits is None:
            return None
        places = int(digits.to_integral_value(rounding=ROUND_DOWN))
    precision = len(number.as_tuple().digits)
    target = -places
    if number.is_zero() or target <= number.adjusted() + 1 - precision:
        return clean_zero(number)
    if target > number.adjusted() + 1:
        return Decimal(0)
    quantum = Decimal((0, (1,), target))
    rounded = number.quantize(
        quantum, rounding=ROUND_HALF_UP, context=Context(prec=precision + 1)
    )
    return _checked(context, rounded)


def _integral(rounding: str) -> Callable[[Context, Decimal], Decimal | None]:
    """构造按指定舍入模式取整的运算函数。

    Args: rounding。
    """

    def compute(context: Context, number: Decimal) -> Decimal | None:
        """按预设舍入模式计算整数值。

        Args: context, number。
        """
        return _checked(context, number.to_integral_value(rounding=rounding))

    return compute


def _sign(_context: Context, number: Decimal) -> Decimal:
    """返回数值的符号标识。

    Args: _context, number。
    """
    if number.is_zero():
        return Decimal(0)
    return Decimal(-1) if number.is_signed() else Decimal(1)


def _mod(context: Context, left: Decimal, right: Decimal) -> Decimal | None:
    """计算十进制取模余数。

    Args: context, left, right。
    """
    pair = _floor_divmod(context, left, right)
    return None if pair is None else pair[1]


def _clamp(_context: Context, args: list[object]) -> object:
    """将输入数值裁剪至指定闭区间内。

    Args: _context, args。
    """
    numbers = [to_decimal(arg, where="CLAMP") for arg in args[:3]]
    if any(number is None for number in numbers):
        return None
    first, low, high = (
        number if number is not None else Decimal(0) for number in numbers
    )
    return clean_zero(max(low, min(high, first)))


def _sqrt(context: Context, number: Decimal) -> Decimal | None:
    """计算非负十进制数的平方根。

    Args: context, number。
    """
    if number < 0:
        return None
    return _guarded(context, lambda guard: guard.sqrt(number))


def _ln(context: Context, number: Decimal) -> Decimal | None:
    """计算正数的自然对数。

    Args: context, number。
    """
    if number <= 0:
        return None
    return _guarded(context, lambda guard: guard.ln(number))


def _log10(context: Context, number: Decimal) -> Decimal | None:
    """计算正数的常用对数。

    Args: context, number。
    """
    if number <= 0:
        return None
    return _guarded(context, lambda guard: guard.log10(number))


def _log2(context: Context, number: Decimal) -> Decimal | None:
    """计算正数的二进制对数。

    Args: context, number。
    """
    if number <= 0:
        return None
    return _guarded(
        context,
        lambda guard: guard.divide(guard.ln(number), guard.ln(Decimal(2))),
    )


def _log(context: Context, args: list[object]) -> object:
    """计算自然对数或指定底数的对数。

    Args: context, args。
    """
    number = to_decimal(args[0], where="LOG")
    if number is None or number <= 0:
        return None
    if len(args) == 1:
        return _ln(context, number)
    base = to_decimal(args[1], where="LOG 的底数")
    if base is None or base <= 0 or base == 1:
        return None
    return _guarded(
        context, lambda guard: guard.divide(guard.ln(number), guard.ln(base))
    )


def _exp(context: Context, number: Decimal) -> Decimal | None:
    """计算自然指数函数值。

    Args: context, number。
    """
    return _guarded(context, lambda guard: guard.exp(number))


def _hypot(context: Context, left: Decimal, right: Decimal) -> Decimal | None:
    """计算两直角边对应的欧几里得范数。

    Args: context, left, right。
    """
    scale = max(left.copy_abs(), right.copy_abs())
    if scale.is_zero():
        return Decimal(0)
    return _guarded(
        context,
        lambda guard: guard.multiply(
            scale,
            guard.sqrt(
                guard.add(
                    guard.power(guard.divide(left, scale), Decimal(2)),
                    guard.power(guard.divide(right, scale), Decimal(2)),
                )
            ),
        ),
    )


def _numbers_of(args: list[object], where: str) -> list[Decimal]:
    """过滤并转换参数列表中的非空数值项。

    Args: args, where。
    """
    found: list[Decimal] = []
    for item in args:
        number = to_decimal(item, where=where)
        if number is not None:
            found.append(number)
    return found


def _sum_decimals(context: Context, numbers: list[Decimal]) -> Decimal | None:
    """计算十进制数值列表的总和。

    Args: context, numbers。
    """
    total = Decimal(0)
    try:
        for number in numbers:
            total = context.add(total, number)
    except DecimalException:
        return None
    return _checked(context, total)


def _aggregate(
    name: str, reducer: Callable[[Context, list[Decimal]], Decimal | None]
) -> DecimalScalarHandler:
    """包装集合归约函数为报告标量聚合处理器。

    Args: name, reducer。
    """

    def compute(context: Context, args: list[object]) -> object:
        """收集有效数值并执行归约计算。

        Args: context, args。
        """
        numbers = _numbers_of(args, name)
        return reducer(context, numbers) if numbers else None

    return compute


def _avg(context: Context, numbers: list[Decimal]) -> Decimal | None:
    """计算十进制数值列表的算术平均值。

    Args: context, numbers。
    """
    total = _sum_decimals(context, numbers)
    if total is None:
        return None
    return _checked(context, context.divide(total, Decimal(len(numbers))))


def _median(context: Context, numbers: list[Decimal]) -> Decimal | None:
    """计算十进制数值列表的中位数。

    Args: context, numbers。
    """
    ordered = sorted(numbers)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return clean_zero(ordered[middle])
    try:
        total = context.add(ordered[middle - 1], ordered[middle])
        return _checked(context, context.divide(total, Decimal(2)))
    except DecimalException:
        return None


def _variance(name: str, *, is_sample: bool) -> DecimalScalarHandler:
    """构造样本方差或总体方差计算处理器。

    Args: name, is_sample。
    """

    def compute(context: Context, args: list[object]) -> object:
        """计算有效数值集合的方差。

        Args: context, args。
        """
        numbers = _numbers_of(args, name)
        size = len(numbers)
        if size == 0 or (is_sample and size < _MIN_SAMPLE_SIZE):
            return None
        mean = _avg(context, numbers)
        if mean is None:
            return None
        try:
            squares = Decimal(0)
            for item in numbers:
                diff = context.subtract(item, mean)
                squares = context.add(squares, context.multiply(diff, diff))
            divisor = Decimal(size - 1 if is_sample else size)
            return _checked(context, context.divide(squares, divisor))
        except DecimalException:
            return None

    return compute


def _stdev(context: Context, args: list[object]) -> object:
    """计算有效数值集合的样本标准差。

    Args: context, args。
    """
    variance = _variance("STDEV", is_sample=True)(context, args)
    if not isinstance(variance, Decimal):
        return None
    return _sqrt(context, variance)


def _coalesce(_context: Context, args: list[object]) -> object:
    """返回参数列表中首个非空值。

    Args: _context, args。
    """
    for item in args:
        if item is not None:
            return item
    return None


def _not(_context: Context, args: list[object]) -> object:
    """按三值语义对输入值执行逻辑取反。

    Args: _context, args。
    """
    flag = truthy(args[0])
    return None if flag is None else (not flag)


def _isblank(_context: Context, args: list[object]) -> object:
    """判断输入值是否为空白值。

    Args: _context, args。
    """
    return is_blank(args[0])


# 基础二元算术运算分派表
_SIMPLE_BINOP: dict[
    type[ast.operator], Callable[[Context, Decimal, Decimal], Decimal]
] = {
    ast.Add: Context.add,
    ast.Sub: Context.subtract,
    ast.Mult: Context.multiply,
    ast.Div: Context.divide,
}

DECIMAL_SCALAR_FUNCS: dict[str, DecimalScalarHandler] = {  # 十进制标量函数表
    "ABS": _unary(
        "ABS", lambda _context, number: clean_zero(number.copy_abs())
    ),
    "ROUND": _round,
    "CEIL": _unary("CEIL", _integral(ROUND_CEILING)),
    "FLOOR": _unary("FLOOR", _integral(ROUND_FLOOR)),
    "TRUNC": _unary("TRUNC", _integral(ROUND_DOWN)),
    "SQRT": _unary("SQRT", _sqrt),
    "POW": _binary("POW", _power),
    "SIGN": _unary("SIGN", _sign),
    "MOD": _binary("MOD", _mod),
    "CLAMP": _clamp,
    "HYPOT": _binary("HYPOT", _hypot),
    "LN": _unary("LN", _ln),
    "LOG10": _unary("LOG10", _log10),
    "LOG2": _unary("LOG2", _log2),
    "LOG": _log,
    "EXP": _unary("EXP", _exp),
    "MIN": _aggregate("MIN", lambda _context, values: clean_zero(min(values))),
    "MAX": _aggregate("MAX", lambda _context, values: clean_zero(max(values))),
    "SUM": _aggregate("SUM", _sum_decimals),
    "AVG": _aggregate("AVG", _avg),
    "MEDIAN": _aggregate("MEDIAN", _median),
    "VAR": _variance("VAR", is_sample=True),
    "VARP": _variance("VARP", is_sample=False),
    "STDEV": _stdev,
    "COALESCE": _coalesce,
    "NOT": _not,
    "ISBLANK": _isblank,
}
