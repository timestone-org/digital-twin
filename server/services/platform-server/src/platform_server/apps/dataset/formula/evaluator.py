"""基于已解析公式与预取上下文执行纯同步公式求值。"""

import ast
import math
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import cast

from platform_server.apps.dataset.formula.analysis import (
    AnalysisModel,
    AnalysisUnavailable,
    ModelMemo,
    PredictArg,
)
from platform_server.apps.dataset.formula.errors import (
    ExternalsNotPrefetched,
    FormulaError,
)
from platform_server.apps.dataset.formula.functions import (
    LAZY_IMPL,
    SCALAR_IMPL,
    kleene,
)
from platform_server.apps.dataset.formula.parser import (
    call_name,
    const_value,
    name_ref,
)
from platform_server.apps.dataset.formula.refs import ParsedFormula
from platform_server.apps.dataset.formula.signatures import (
    ALL_FUNCS,
    PREDICT_FUNC,
    PREV_FUNC,
    WINDOW_FUNCS,
)
from platform_server.apps.dataset.formula.values import (
    finite,
    finite_constant,
    to_number,
    truthy,
)
from platform_server.apps.dataset.formula.windows import (
    WindowSpec,
    parse_complete_window,
    parse_window,
)

# 预取外部依赖键（跨行、时间窗、整列与跨表）
ExternalKey = tuple[str | int, ...]

_PREV_WITH_STEPS = 2  # 指定回溯期数时的参数数量


def _safe_pow(left: float, right: float) -> float | None:
    """执行幂运算，溢出或定义域外时返回空。Args: left, right。"""
    try:
        return finite(math.pow(left, right))
    except (OverflowError, ValueError):
        return None


# 二元算术运算符映射
_BINOP: dict[type[ast.operator], Callable[[float, float], float | None]] = {
    ast.Add: lambda left, right: left + right,
    ast.Sub: lambda left, right: left - right,
    ast.Mult: lambda left, right: left * right,
    ast.Div: lambda left, right: None if right == 0 else left / right,
    ast.FloorDiv: lambda left, right: None if right == 0 else left // right,
    ast.Mod: lambda left, right: None if right == 0 else left % right,
    ast.Pow: _safe_pow,
}


@dataclass
class EvalContext:
    """保存单次公式求值所需的全部上下文输入。"""

    # 当前行已知列值
    values: dict[str, object] = field(default_factory=dict[str, object])
    # 预取的跨行、窗口、整列与跨表外部值
    externals: dict[ExternalKey, object] = field(
        default_factory=dict[ExternalKey, object]
    )
    # 当前行的时刻
    row_ts: datetime | None = None
    # 本批次共用的预测结果备忘
    model_memo: "ModelMemo | None" = None


def evaluate(parsed: ParsedFormula, context: EvalContext) -> object:
    """求值一条已解析公式并返回结果。Args: parsed, context。"""
    return _Evaluator(parsed, context).run()


class _Evaluator:
    """执行单条公式的求值器。"""

    def __init__(self, parsed: ParsedFormula, context: EvalContext) -> None:
        """绑定待求值公式与求值上下文。Args: parsed, context。"""
        self._parsed = parsed
        self._context = context

    def run(self) -> object:
        """求值公式根节点并返回结果。"""
        return self.visit(self._parsed.tree.body)

    def visit(self, node: ast.expr) -> object:
        """求值指定语法节点。Args: node。"""
        if isinstance(node, ast.Constant):
            return finite_constant(node.value)
        if isinstance(node, ast.Name):
            return self._reference(node)
        if isinstance(node, ast.Call):
            return self._call(node)
        return self._operator(node)

    def _operator(self, node: ast.expr) -> object:
        """求值运算符与条件表达式节点。Args: node。"""
        if isinstance(node, ast.BinOp):
            return self._binop(node)
        if isinstance(node, ast.UnaryOp):
            return self._unaryop(node)
        if isinstance(node, ast.BoolOp):
            return self._boolop(node)
        if isinstance(node, ast.Compare):
            return self._compare(node)
        if isinstance(node, ast.IfExp):
            return self._ifexp(node)
        raise FormulaError(f"无法求值的表达式：{type(node).__name__}")

    def _external(self, key: ExternalKey) -> object:
        """读取预取的外部值，缺键时抛错。Args: key。"""
        if key not in self._context.externals:
            raise ExternalsNotPrefetched(
                f"外部值未预取：{key}；"
                "调用方须先经 build_externals 装好取数相位"
            )
        return self._context.externals[key]

    def _reference(self, node: ast.Name) -> object:
        """读取本表列值或预取的跨表引用值。Args: node。"""
        external = self._parsed.external_placeholders.get(node.id)
        if external is not None:
            return self._external(("ext", external.table_code, external.key))
        return self._context.values.get(self._parsed.placeholders[node.id])

    def _call(self, node: ast.Call) -> object:
        """求值函数调用节点。Args: node。"""
        name = call_name(node)
        if name == PREDICT_FUNC:
            return self._predict(node)
        key = self._history_key(name, node)
        if key is not None:
            return self._external(key)
        lazy = LAZY_IMPL.get(name)
        if lazy is not None:
            return lazy(node.args, self.visit)
        scalar = SCALAR_IMPL.get(name)
        if scalar is None:  # pragma: no cover - 三张名单由契约测试锁死
            raise FormulaError(f"未实现的函数 {name}")
        return scalar([self.visit(arg) for arg in node.args])

    def _predict(self, node: ast.Call) -> object:
        """求值分析模型预测调用节点。Args: node。"""
        code = str(const_value(node.args[0]))
        model = self._external(("model", code))
        if isinstance(model, AnalysisUnavailable):
            raise FormulaError(model.reason)
        if not isinstance(model, AnalysisModel):  # pragma: no cover - 装配保证
            raise FormulaError(f"模型「{code}」不可用")
        dtypes = _entry_dtypes_of(model)
        args = [
            _predict_arg(
                self.visit(item),
                dtypes[seat] if seat < len(dtypes) else None,
            )
            for seat, item in enumerate(node.args[1:])
        ]
        return self._predicted(code, model, args)

    def _predicted(
        self, code: str, model: AnalysisModel, args: list[PredictArg]
    ) -> object:
        """按备忘状态返回结果、记录请求或直接预测。Args: code, model, args。"""
        memo = self._context.model_memo
        at = self._context.row_ts
        if memo is None:
            return model.predict(args, at)
        key = (code, tuple(args), at)
        if key in memo.values:
            return memo.values[key]
        if key in memo.errors:
            raise FormulaError(memo.errors[key])
        if memo.is_collecting:
            memo.requests.append(key)
            return None
        return model.predict(args, at)

    def _history_key(self, name: str, node: ast.Call) -> ExternalKey | None:
        """生成跨行、时间窗或整列函数的外部依赖键。Args: name, node。"""
        if name == PREV_FUNC:
            key = self._parsed.placeholders[name_ref(node.args[0])]
            steps = (
                const_value(node.args[1])
                if len(node.args) == _PREV_WITH_STEPS
                else 1
            )
            return ("prev", key, int(steps))
        if name in WINDOW_FUNCS:
            key = self._parsed.placeholders[name_ref(node.args[0])]
            spec = self._window_spec(name, node)
            return ("win", name, key, spec.literal)
        if name in ALL_FUNCS:
            return (
                "all",
                name,
                self._parsed.placeholders[name_ref(node.args[0])],
            )
        return None

    def _window_spec(self, name: str, node: ast.Call) -> WindowSpec:
        """获取时间窗调用对应的规范规格。Args: name, node。"""
        raw = str(const_value(node.args[1]))
        step: object = (
            const_value(node.args[2]) if name == "SUM_COMPLETE_OVER" else None
        )
        cached = self._parsed.window_specs.get((name, raw, step))
        if cached is not None:
            return cached
        if name == "SUM_COMPLETE_OVER":
            return parse_complete_window(raw, step)
        return parse_window(raw)

    def _binop(self, node: ast.BinOp) -> object:
        """求值二元算术与幂运算，任一操作数为空时返回空。Args: node。"""
        left = to_number(self.visit(node.left), where="算术运算")
        right = to_number(self.visit(node.right), where="算术运算")
        if left is None or right is None:
            return None
        function = _BINOP.get(type(node.op))
        if function is None:  # pragma: no cover - 解析期白名单已拦
            raise FormulaError(f"不支持的运算符 {type(node.op).__name__}")
        result = function(left, right)
        return None if result is None else finite(result)

    def _unaryop(self, node: ast.UnaryOp) -> object:
        """求值一元逻辑非与正负号运算。Args: node。"""
        value = self.visit(node.operand)
        if isinstance(node.op, ast.Not):
            flag = truthy(value)
            return None if flag is None else (not flag)
        number = to_number(value, where="正负号")
        if number is None:
            return None
        return -number if isinstance(node.op, ast.USub) else number

    def _boolop(self, node: ast.BoolOp) -> object:
        """求值中缀逻辑与或运算。Args: node。"""
        return kleene(
            (self.visit(value) for value in node.values),
            should_stop_on=not isinstance(node.op, ast.And),
        )

    def _ifexp(self, node: ast.IfExp) -> object:
        """求值条件三元表达式。Args: node。"""
        flag = truthy(self.visit(node.test))
        if flag is None:
            return None
        return self.visit(node.body if flag else node.orelse)

    def _compare(self, node: ast.Compare) -> object:
        """求值链式比较表达式。Args: node。"""
        left = self.visit(node.left)
        for link, right_node in zip(node.ops, node.comparators, strict=True):
            right = self.visit(right_node)
            outcome = _compare_pair(left, right, link)
            if outcome is None or outcome is False:
                return outcome
            left = right
        return True


def _compare_pair(left: object, right: object, link: ast.cmpop) -> object:
    """比较一对值，字符串按字典序，其余按数值口径。Args: left, right, link。"""
    if left is None or right is None:
        return None
    if isinstance(left, str) and isinstance(right, str):
        return _apply(link, left, right)
    left_number = to_number(left, where="比较")
    right_number = to_number(right, where="比较")
    if left_number is None or right_number is None:
        return None
    return _apply(link, left_number, right_number)


def _apply[T: (float, str)](link: ast.cmpop, left: T, right: T) -> bool:
    """对同类型操作数应用比较运算符。Args: link, left, right。"""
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
    raise FormulaError(f"不支持的比较符 {type(link).__name__}")


def _entry_dtypes_of(model: AnalysisModel) -> tuple[str, ...]:
    """提取模型声明的入口列类型元组。Args: model。"""
    raw: object = getattr(model, "entry_dtypes", ())
    if isinstance(raw, tuple):
        items = cast("tuple[object, ...]", raw)
        return tuple(item for item in items if isinstance(item, str))
    return ()


def _predict_arg(raw: object, expected_dtype: str | None) -> PredictArg:
    """按模型入口列类型准备预测实参。Args: raw, expected_dtype。"""
    if expected_dtype == "bool":
        if raw is None or isinstance(raw, bool):
            return raw
        return to_number(raw, where="PREDICT")
    if expected_dtype == "string":
        if raw is None or isinstance(raw, (str, bool)):
            return raw
        return to_number(raw, where="PREDICT")
    return to_number(raw)
