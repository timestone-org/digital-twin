"""提供报告指标表达式的依赖解析与十进制求值入口。"""

import ast
from collections.abc import Callable
from decimal import Decimal

from platform_server.apps.dataset.formula import (
    FormulaError,
    ParsedFormula,
    parse_formula,
    parse_window,
    window_lower_bound,
)
from platform_server.apps.dataset.formula.parser import call_name
from platform_server.apps.dataset.services.report_formula_math import (
    apply_binop,
    call_scalar,
    clean_zero,
    decimal_context,
    finite_decimal_constant,
    kleene,
    to_decimal,
    truthy,
)

__all__ = [
    "FormulaError",
    "evaluate_metrics",
    "metric_references",
    "parse_window",
    "window_lower_bound",
]

_Visit = Callable[[ast.expr], object]
_LazyHandler = Callable[[list[ast.expr], _Visit], object]


def metric_references(expression: str) -> frozenset[str]:
    """解析报告表达式引用的指标集合。

    Args: expression。
    """
    return frozenset(_parse_report_formula(expression).deps.same_row)


def evaluate_metrics(expression: str, values: dict[str, object]) -> object:
    """按十进制语义求值报告指标表达式。

    Args: expression, values。
    """
    parsed = _parse_report_formula(expression)
    return _DecimalEvaluator(parsed, values).run()


def _parse_report_formula(expression: str) -> ParsedFormula:
    """解析报告表达式并校验不包含跨行或外部依赖。

    Args: expression。
    """
    parsed = parse_formula(expression)
    deps = parsed.deps
    if deps.prev or deps.window or deps.whole or deps.external or deps.model:
        raise FormulaError(
            "报告表达式只能引用已定义指标，跨期取数请配置指标偏移"
        )
    return parsed


def _lazy_if(args: list[ast.expr], visit: _Visit) -> object:
    """按短路语义求值 IF 条件表达式。

    Args: args, visit。
    """
    flag = truthy(visit(args[0]))
    if flag is None:
        return None
    return visit(args[1]) if flag else visit(args[2])


def _lazy_ifs(args: list[ast.expr], visit: _Visit) -> object:
    """按短路语义求值多分支 IFS 条件表达式。

    Args: args, visit。
    """
    for index in range(0, len(args) - 1, 2):
        flag = truthy(visit(args[index]))
        if flag is None:
            return None
        if flag:
            return visit(args[index + 1])
    return visit(args[-1])


def _lazy_and(args: list[ast.expr], visit: _Visit) -> object:
    """按三值短路语义求值逻辑与函数。

    Args: args, visit。
    """
    return kleene((visit(arg) for arg in args), should_stop_on=False)


def _lazy_or(args: list[ast.expr], visit: _Visit) -> object:
    """按三值短路语义求值逻辑或函数。

    Args: args, visit。
    """
    return kleene((visit(arg) for arg in args), should_stop_on=True)


_LAZY_HANDLERS: dict[str, _LazyHandler] = {  # 惰性求值函数分派表
    "IF": _lazy_if,
    "IFS": _lazy_ifs,
    "AND": _lazy_and,
    "OR": _lazy_or,
}


class _DecimalEvaluator:
    """单次报告表达式的十进制求值器。"""

    def __init__(
        self, parsed: ParsedFormula, values: dict[str, object]
    ) -> None:
        """初始化求值器及其指标取值映射。

        Args: parsed, values。
        """
        self._parsed = parsed
        self._values = values
        self._context = decimal_context()

    def run(self) -> object:
        """执行表达式求值并返回结果。"""
        return self.visit(self._parsed.tree.body)

    def visit(self, node: ast.expr) -> object:
        """按语法节点类型求值表达式。

        Args: node。
        """
        if isinstance(node, ast.Constant):
            return finite_decimal_constant(node.value)
        if isinstance(node, ast.Name):
            return self._values.get(self._parsed.placeholders[node.id])
        if isinstance(node, ast.Call):
            return self._call(node)
        return self._operator(node)

    def _call(self, node: ast.Call) -> object:
        """求值函数调用节点。

        Args: node。
        """
        name = call_name(node)
        lazy = _LAZY_HANDLERS.get(name)
        if lazy is not None:
            return lazy(node.args, self.visit)
        evaluated = [self.visit(arg) for arg in node.args]
        return call_scalar(self._context, name, evaluated)

    def _operator(self, node: ast.expr) -> object:
        """求值各类运算符与条件表达式节点。

        Args: node。
        """
        if isinstance(node, ast.BinOp):
            return self._binop(node)
        if isinstance(node, ast.UnaryOp):
            return self._unaryop(node)
        if isinstance(node, ast.BoolOp):
            return kleene(
                (self.visit(item) for item in node.values),
                should_stop_on=not isinstance(node.op, ast.And),
            )
        if isinstance(node, ast.Compare):
            return self._compare(node)
        if isinstance(node, ast.IfExp):
            return self._ifexp(node)
        raise FormulaError(  # pragma: no cover - 解析期白名单已拦
            f"无法求值的表达式：{type(node).__name__}"
        )

    def _binop(self, node: ast.BinOp) -> object:
        """求值二元算术运算节点。

        Args: node。
        """
        left = to_decimal(self.visit(node.left), where="算术运算")
        right = to_decimal(self.visit(node.right), where="算术运算")
        if left is None or right is None:
            return None
        return apply_binop(self._context, node.op, left, right)

    def _unaryop(self, node: ast.UnaryOp) -> object:
        """求值一元运算节点。

        Args: node。
        """
        value = self.visit(node.operand)
        if isinstance(node.op, ast.Not):
            flag = truthy(value)
            return None if flag is None else (not flag)
        number = to_decimal(value, where="正负号")
        if number is None:
            return None
        return clean_zero(-number) if isinstance(node.op, ast.USub) else number

    def _ifexp(self, node: ast.IfExp) -> object:
        """求值三元条件表达式节点。

        Args: node。
        """
        flag = truthy(self.visit(node.test))
        if flag is None:
            return None
        return self.visit(node.body if flag else node.orelse)

    def _compare(self, node: ast.Compare) -> object:
        """求值链式比较表达式节点。

        Args: node。
        """
        left = self.visit(node.left)
        for link, right_node in zip(node.ops, node.comparators, strict=True):
            right = self.visit(right_node)
            outcome = _compare_pair(left, right, link)
            if outcome is None or outcome is False:
                return outcome
            left = right
        return True


def _compare_pair(left: object, right: object, link: ast.cmpop) -> object:
    """比较一对值并返回三值比较结果。

    Args: left, right, link。
    """
    if left is None or right is None:
        return None
    if isinstance(left, str) and isinstance(right, str):
        return _apply_compare(link, left, right)
    left_number = to_decimal(left, where="比较")
    right_number = to_decimal(right, where="比较")
    if left_number is None or right_number is None:
        return None
    return _apply_compare(link, left_number, right_number)


def _apply_compare[T: (Decimal, str)](
    link: ast.cmpop, left: T, right: T
) -> bool:
    """按比较运算符比较同类型操作数。

    Args: link, left, right。
    """
    if isinstance(link, ast.Eq):
        return left == right
    if isinstance(link, ast.NotEq):
        return left != right
    if isinstance(link, ast.Lt):
        return left < right
    if isinstance(link, ast.LtE):
        return left <= right
    if isinstance(link, ast.Gt):
        return left > right
    if isinstance(link, ast.GtE):
        return left >= right
    raise FormulaError(  # pragma: no cover - 解析期白名单已拦
        f"不支持的比较符 {type(link).__name__}"
    )
