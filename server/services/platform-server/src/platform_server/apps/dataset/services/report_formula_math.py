"""报告公式的十进制数值语义、二元运算与标量函数实现。"""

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

DECIMAL_PRECISION = 28  # 有效位数，与台账/报告十进制聚合保持一致
GUARD_PRECISION = 32  # 超越函数中间保护位数，减少末位舍入噪声
MAX_EXPONENT = 308  # 十进制数量级上限，防止超大指数导致展开内存膨胀
_MIN_SAMPLE_SIZE = 2  # 样本方差/标准差最小样本数

DecimalScalarHandler = Callable[[Context, list[object]], object]


def decimal_context(precision: int = DECIMAL_PRECISION) -> Context:
    """构造独立十进制上下文，避免模块级可变状态。Args: precision。"""
    return Context(prec=precision, Emax=MAX_EXPONENT, Emin=-MAX_EXPONENT)


def clean_zero(number: Decimal) -> Decimal:
    """规范化正负零为单一 Decimal(0)。Args: number。"""
    return Decimal(0) if number.is_zero() else number


def to_decimal(value: object, *, where: str = "运算") -> Decimal | None:
    """转换为有限 Decimal；空值与非有限值返回 None，类型非法抛 FormulaError。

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
    """将有限数字字面量转为精确 Decimal，越界字面量当场报错。Args: value。"""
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
    """按公式三值语义判断真假，空与非有限值返回 None。Args: value。"""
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
    """Kleene 三值逻辑：见决定性取值短路，未知继续向后求值。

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
    """十进制二元算术，除零、定义域外与溢出收敛为 None。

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
    """调用报告十进制标量函数，三角与常量安全委托给有限浮点实现。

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
    if not number.is_finite():
        return None
    if number.is_zero():
        return Decimal(0)
    if abs(number.adjusted()) > MAX_EXPONENT:
        raise FormulaError(f"{where}遇到超出可表示范围的数值")
    return number


def _from_text(value: str, *, where: str) -> Decimal | None:
    text = value.strip()
    if not text:
        return None
    try:
        number = Decimal(text)
    except InvalidOperation as error:
        raise FormulaError(f"{where}遇到非数字值 '{value}'") from error
    return _bounded_input(number, where=where)


def _number_truthy(value: Decimal | int | float) -> bool | None:
    if isinstance(value, Decimal):
        return None if not value.is_finite() else not value.is_zero()
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value != 0


def _text_truthy(value: str) -> bool | None:
    try:
        number = Decimal(value.strip())
    except InvalidOperation:
        return True
    return None if not number.is_finite() else not number.is_zero()


def _checked(context: Context, number: Decimal) -> Decimal | None:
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
    """用保护位求值超越函数后回收到目标精度，异常收敛为 None。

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
    """按向下取整与除数符号口径求商和余数，与电子表格 MOD 一致。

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
    def compute(context: Context, args: list[object]) -> object:
        number = to_decimal(args[0], where=name)
        if number is None:
            return None
        return operation(context, number)

    return compute


def _binary(
    name: str,
    operation: Callable[[Context, Decimal, Decimal], Decimal | None],
) -> DecimalScalarHandler:
    def compute(context: Context, args: list[object]) -> object:
        left = to_decimal(args[0], where=name)
        right = to_decimal(args[1], where=name)
        if left is None or right is None:
            return None
        return operation(context, left, right)

    return compute


def _round(context: Context, args: list[object]) -> object:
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
    def compute(context: Context, number: Decimal) -> Decimal | None:
        return _checked(context, number.to_integral_value(rounding=rounding))

    return compute


def _sign(_context: Context, number: Decimal) -> Decimal:
    if number.is_zero():
        return Decimal(0)
    return Decimal(-1) if number.is_signed() else Decimal(1)


def _mod(context: Context, left: Decimal, right: Decimal) -> Decimal | None:
    pair = _floor_divmod(context, left, right)
    return None if pair is None else pair[1]


def _clamp(_context: Context, args: list[object]) -> object:
    numbers = [to_decimal(arg, where="CLAMP") for arg in args[:3]]
    if any(number is None for number in numbers):
        return None
    first, low, high = (
        number if number is not None else Decimal(0) for number in numbers
    )
    return clean_zero(max(low, min(high, first)))


def _sqrt(context: Context, number: Decimal) -> Decimal | None:
    if number < 0:
        return None
    return _guarded(context, lambda guard: guard.sqrt(number))


def _ln(context: Context, number: Decimal) -> Decimal | None:
    if number <= 0:
        return None
    return _guarded(context, lambda guard: guard.ln(number))


def _log10(context: Context, number: Decimal) -> Decimal | None:
    if number <= 0:
        return None
    return _guarded(context, lambda guard: guard.log10(number))


def _log2(context: Context, number: Decimal) -> Decimal | None:
    if number <= 0:
        return None
    return _guarded(
        context,
        lambda guard: guard.divide(guard.ln(number), guard.ln(Decimal(2))),
    )


def _log(context: Context, args: list[object]) -> object:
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
    return _guarded(context, lambda guard: guard.exp(number))


def _hypot(context: Context, left: Decimal, right: Decimal) -> Decimal | None:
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
    found: list[Decimal] = []
    for item in args:
        number = to_decimal(item, where=where)
        if number is not None:
            found.append(number)
    return found


def _sum_decimals(context: Context, numbers: list[Decimal]) -> Decimal | None:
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
    def compute(context: Context, args: list[object]) -> object:
        numbers = _numbers_of(args, name)
        return reducer(context, numbers) if numbers else None

    return compute


def _avg(context: Context, numbers: list[Decimal]) -> Decimal | None:
    total = _sum_decimals(context, numbers)
    if total is None:
        return None
    return _checked(context, context.divide(total, Decimal(len(numbers))))


def _median(context: Context, numbers: list[Decimal]) -> Decimal | None:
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
    def compute(context: Context, args: list[object]) -> object:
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
    variance = _variance("STDEV", is_sample=True)(context, args)
    if not isinstance(variance, Decimal):
        return None
    return _sqrt(context, variance)


def _coalesce(_context: Context, args: list[object]) -> object:
    for item in args:
        if item is not None:
            return item
    return None


def _not(_context: Context, args: list[object]) -> object:
    flag = truthy(args[0])
    return None if flag is None else (not flag)


def _isblank(_context: Context, args: list[object]) -> object:
    return is_blank(args[0])


_SIMPLE_BINOP: dict[
    type[ast.operator], Callable[[Context, Decimal, Decimal], Decimal]
] = {
    ast.Add: Context.add,
    ast.Sub: Context.subtract,
    ast.Mult: Context.multiply,
    ast.Div: Context.divide,
}

DECIMAL_SCALAR_FUNCS: dict[str, DecimalScalarHandler] = {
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
