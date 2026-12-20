"""提供判空、兜底、取非以及惰性逻辑分支函数实现。"""

import ast
from collections.abc import Callable, Iterable

from platform_server.apps.dataset.formula.functions.wrappers import ScalarImpl
from platform_server.apps.dataset.formula.values import is_blank, truthy

Visit = Callable[[ast.expr], object]
LazyImpl = Callable[[list[ast.expr], Visit], object]


def kleene(values: Iterable[object], *, should_stop_on: bool) -> bool | None:
    """按三值逻辑计算一组条件的合取或析取结果。

    Args: values, should_stop_on（决定性短路布尔值）。
    """
    has_unknown = False
    for value in values:
        flag = truthy(value)
        if flag is None:
            has_unknown = True
        elif flag is should_stop_on:
            return should_stop_on
    return None if has_unknown else (not should_stop_on)


def _coalesce(args: list[object]) -> object:
    """返回首个非空值实参。

    Args: args。
    """
    for value in args:
        if value is not None:
            return value
    return None


def _not(args: list[object]) -> object:
    """计算条件的逻辑取非结果。

    Args: args。
    """
    flag = truthy(args[0])
    return None if flag is None else (not flag)


def _isblank(args: list[object]) -> object:
    """判断传入值是否为空。

    Args: args。
    """
    return is_blank(args[0])


def _lazy_if(args: list[ast.expr], visit: Visit) -> object:
    """按条件求值双分支表达式并返回选中分支结果。

    Args: args, visit。
    """
    flag = truthy(visit(args[0]))
    if flag is None:
        return None
    return visit(args[1]) if flag else visit(args[2])


def _lazy_ifs(args: list[ast.expr], visit: Visit) -> object:
    """按顺序评估多分支条件并返回首个命中分支结果。

    Args: args, visit。
    """
    for index in range(0, len(args) - 1, 2):
        flag = truthy(visit(args[index]))
        if flag is None:
            return None
        if flag:
            return visit(args[index + 1])
    return visit(args[-1])


def _lazy_and(args: list[ast.expr], visit: Visit) -> object:
    """计算多条件的逻辑与结果。

    Args: args, visit。
    """
    return kleene((visit(arg) for arg in args), should_stop_on=False)


def _lazy_or(args: list[ast.expr], visit: Visit) -> object:
    """计算多条件的逻辑或结果。

    Args: args, visit。
    """
    return kleene((visit(arg) for arg in args), should_stop_on=True)


LOGIC_IMPL: dict[str, ScalarImpl] = {  # 即时求值逻辑函数实现映射
    "COALESCE": _coalesce,
    "NOT": _not,
    "ISBLANK": _isblank,
}

LAZY_IMPL: dict[str, LazyImpl] = {  # 惰性求值逻辑函数实现映射
    "IF": _lazy_if,
    "IFS": _lazy_ifs,
    "AND": _lazy_and,
    "OR": _lazy_or,
}
