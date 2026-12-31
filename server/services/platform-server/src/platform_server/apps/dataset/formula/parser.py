"""解析并校验公式表达式，提取列引用与外部依赖信息。"""

import ast
from typing import Any

from platform_server.apps.dataset.formula.errors import FormulaError
from platform_server.apps.dataset.formula.library import (
    EMPTY_LIBRARY,
    FX_CODE_RE,
    FormulaLibrary,
)
from platform_server.apps.dataset.formula.macros import Expansion, expand_macros
from platform_server.apps.dataset.formula.refs import (
    ExternalRef,
    FormulaDeps,
    ModelRef,
    ParsedFormula,
    PrevRef,
    WholeRef,
    WindowRef,
    WindowSpecKey,
)
from platform_server.apps.dataset.formula.signatures import (
    ALL_FUNCS,
    MAX_PREDICT_ARGS,
    MAX_PREV_N,
    PREDICT_FUNC,
    PREV_FUNC,
    SCALAR_FUNCS,
    WINDOW_FUNCS,
)
from platform_server.apps.dataset.formula.tokens import (
    split_external,
    to_expression,
)
from platform_server.apps.dataset.formula.windows import (
    WindowSpec,
    parse_complete_window,
    parse_window,
)

_ALLOWED_NODES = (  # 允许的表达式节点类型
    ast.Expression,
    ast.BinOp,
    ast.UnaryOp,
    ast.BoolOp,
    ast.Compare,
    ast.IfExp,
    ast.Call,
    ast.Constant,
    ast.Name,
    ast.Load,
)
_ALLOWED_OPS = (  # 允许的运算符节点类型
    ast.Add,
    ast.Sub,
    ast.Mult,
    ast.Div,
    ast.FloorDiv,
    ast.Mod,
    ast.Pow,
    ast.USub,
    ast.UAdd,
    ast.Not,
    ast.And,
    ast.Or,
    ast.Eq,
    ast.NotEq,
    ast.Lt,
    ast.LtE,
    ast.Gt,
    ast.GtE,
)
_LITERAL_TYPES = (int, float, str, bool, type(None))  # 允许的字面量类型
_MIN_PREDICT_ARGS = 2  # PREDICT 最少实参个数
_SCALAR_TO_ALL = {  # 标量聚合到整列聚合函数的对应关系
    "MIN": "MIN_ALL",
    "MAX": "MAX_ALL",
    "SUM": "SUM_ALL",
    "AVG": "AVG_ALL",
}
_MULTI_VALUE_AGGS = ("MEDIAN", "STDEV", "VAR", "VARP")  # 需多值的统计函数名
_IF_ARGS = 3  # IF 实参个数与 IFS 实参下限
_TWO_ARGS = 2  # 双参形式函数的实参个数


def parse_formula(
    source: str,
    known_keys: set[str] | None = None,
    *,
    library: FormulaLibrary = EMPTY_LIBRARY,
) -> ParsedFormula:
    """解析并校验单条公式表达式。

    Args: source, known_keys, library。
    """
    if not source or not source.strip():
        raise FormulaError("公式不能为空")
    tree, placeholders, codes = to_expression(source)
    state = Expansion(library=library, placeholders=placeholders)
    deps = FormulaDeps()
    window_specs: dict[WindowSpecKey, WindowSpec] = {}
    try:
        tree = expand_macros(tree, codes, state)
        _Walker(placeholders, deps, window_specs).walk(tree)
    except RecursionError as error:
        raise FormulaError("公式嵌套过深，请拆成多列分步计算") from error
    if known_keys is not None:
        _require_known(deps, known_keys)
    return ParsedFormula(
        source=source,
        tree=tree,
        placeholders=placeholders,
        external_placeholders=_external_placeholders(placeholders),
        deps=deps,
        used_fx=frozenset(state.used),
        window_specs=window_specs,
    )


def call_name(node: ast.Call) -> str:
    """返回函数调用节点的函数名。

    Args: node。
    """
    if not isinstance(node.func, ast.Name):  # pragma: no cover - 解析期已拦
        raise FormulaError("函数调用形态非法")
    return node.func.id


def name_ref(node: ast.expr) -> str:
    """返回列引用实参的占位符标识。

    Args: node。
    """
    if not isinstance(node, ast.Name):  # pragma: no cover - 解析期已拦
        raise FormulaError("该位置必须是列引用，写作 {列key}")
    return node.id


def const_value(node: ast.expr) -> Any:
    """返回字面量实参节点的值。

    Args: node。
    """
    if not isinstance(node, ast.Constant):  # pragma: no cover - 解析期已拦
        raise FormulaError("该位置必须是字面量")
    return node.value


def collect_arms(
    node: ast.expr, arms: list[tuple[ast.expr, ast.expr]]
) -> ast.expr:
    """收集连续条件分支并返回兜底表达式节点。

    Args: node, arms。
    """
    if isinstance(node, ast.IfExp):
        arms.append((node.test, node.body))
        return collect_arms(node.orelse, arms)
    if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Name):
        return node
    name = node.func.id
    if name == "IF" and len(node.args) == _IF_ARGS:
        arms.append((node.args[0], node.args[1]))
        return collect_arms(node.args[2], arms)
    if name == "IFS" and len(node.args) >= _IF_ARGS and len(node.args) % 2:
        arms.extend(
            (node.args[index], node.args[index + 1])
            for index in range(0, len(node.args) - 1, 2)
        )
        return collect_arms(node.args[-1], arms)
    return node


class _Walker:
    """执行公式语法树白名单校验并抽取依赖。"""

    def __init__(
        self,
        placeholders: dict[str, str],
        deps: FormulaDeps,
        window_specs: dict[WindowSpecKey, WindowSpec],
    ) -> None:
        """初始化遍历器的占位映射、依赖收集器与时间窗规格缓存。

        Args: placeholders, deps, window_specs。
        """
        self._placeholders = placeholders
        self._deps = deps
        self._window_specs = window_specs

    def walk(self, node: ast.AST) -> None:
        """遍历并校验单个语法节点。

        Args: node。
        """
        if isinstance(node, ast.Call):
            self._call(node)
            return
        if not isinstance(node, _ALLOWED_NODES):
            raise FormulaError(f"公式不支持的写法：{type(node).__name__}")
        if isinstance(node, ast.Name):
            self._reference(node)
            return
        if isinstance(node, ast.Constant):
            if not isinstance(node.value, _LITERAL_TYPES):
                raise FormulaError(
                    "公式里只允许数字 / 字符串 / 布尔 / null 字面量"
                )
            return
        self._children(node)

    def _children(self, node: ast.AST) -> None:
        """校验节点运算符并遍历其子节点。

        Args: node。
        """
        for operator in _iter_ops(node):
            if not isinstance(operator, _ALLOWED_OPS):
                raise FormulaError(
                    f"公式不支持的运算符：{type(operator).__name__}"
                )
        for child in ast.iter_child_nodes(node):
            if isinstance(
                child, (ast.operator, ast.unaryop, ast.boolop, ast.cmpop)
            ):
                continue
            self.walk(child)

    def _reference(self, node: ast.Name) -> None:
        """校验并记录本表或跨表列引用依赖。

        Args: node。
        """
        if node.id not in self._placeholders:
            raise FormulaError(
                f"未知标识符 '{node.id}'；列引用请写作 {{列key}}，"
                "函数名区分大小写"
            )
        ref = self._placeholders[node.id]
        external = split_external(ref)
        if external is None:
            self._deps.same_row.add(ref)
            return
        self._deps.external.add(
            ExternalRef(table_code=external[0], key=external[1])
        )

    def _call(self, node: ast.Call) -> None:
        """校验函数调用并分发抽取对应依赖。

        Args: node。
        """
        if node.keywords:
            raise FormulaError("函数不支持关键字参数")
        if not isinstance(node.func, ast.Name):
            raise FormulaError("只能调用内置函数，不支持属性调用")
        name = node.func.id
        if name == PREV_FUNC:
            self._prev(node)
            return
        if name == PREDICT_FUNC:
            self._predict(node)
            return
        if name in WINDOW_FUNCS:
            self._window(name, node)
            return
        if name in ALL_FUNCS:
            self._whole(name, node)
            return
        if name not in SCALAR_FUNCS:
            raise FormulaError(_unknown_function(name))
        self._scalar(name, node)

    def _prev(self, node: ast.Call) -> None:
        """校验跨行引用函数调用并记录依赖。

        Args: node。
        """
        if not 1 <= len(node.args) <= _TWO_ARGS:
            raise FormulaError("PREV 用法：PREV({列key}) 或 PREV({列key}, n)")
        key = self._column_ref_of(node.args[0], allow_external=False)
        steps = (
            _const_steps_of(node.args[1]) if len(node.args) == _TWO_ARGS else 1
        )
        if not 1 <= steps <= MAX_PREV_N:
            raise FormulaError(f"PREV 的 n 需在 1..{MAX_PREV_N}")
        self._deps.prev.add(PrevRef(key=key, steps=steps))

    def _predict(self, node: ast.Call) -> None:
        """校验模型预测函数调用并记录依赖。

        Args: node。
        """
        self._deps.model.add(ModelRef(code=_predict_code_of(node)))
        for argument in node.args[1:]:
            self.walk(argument)

    def _window(self, name: str, node: ast.Call) -> None:
        """校验时间窗聚合调用并记录依赖。

        Args: name, node。
        """
        if name == "SUM_COMPLETE_OVER":
            self._complete_window(node)
            return
        if len(node.args) != _TWO_ARGS:
            raise FormulaError(f"{name} 用法：{name}({{列key}}, '1h')")
        key = self._column_ref_of(node.args[0], allow_external=True)
        raw = _const_str_of(node.args[1])
        spec = parse_window(raw)
        self._window_specs[(name, raw, None)] = spec
        self._deps.window.add(WindowRef(func=name, key=key, spec=spec))

    def _complete_window(self, node: ast.Call) -> None:
        """校验完整自然日合计调用并记录依赖。

        Args: node。
        """
        if len(node.args) != _TWO_ARGS + 1:
            raise FormulaError(
                "SUM_COMPLETE_OVER 用法：SUM_COMPLETE_OVER({列}, 'today', 300)"
            )
        key = self._column_ref_of(node.args[0], allow_external=True)
        raw = _const_str_of(node.args[1])
        step_node = node.args[2]
        step: object = (
            step_node.value if isinstance(step_node, ast.Constant) else None
        )
        spec = parse_complete_window(raw, step)
        self._window_specs[("SUM_COMPLETE_OVER", raw, step)] = spec
        self._deps.window.add(
            WindowRef(func="SUM_COMPLETE_OVER", key=key, spec=spec)
        )

    def _whole(self, name: str, node: ast.Call) -> None:
        """校验整列聚合调用并记录依赖。

        Args: name, node。
        """
        if len(node.args) != 1:
            raise FormulaError(f"{name} 用法：{name}({{列key}})")
        key = self._column_ref_of(node.args[0], allow_external=True)
        self._deps.whole.add(WholeRef(func=name, key=key))

    def _scalar(self, name: str, node: ast.Call) -> None:
        """校验标量函数调用并递归校验其实参。

        Args: name, node。
        """
        self._reject_single_column(name, node)
        _check_arity(name, len(node.args))
        for arg in node.args:
            self.walk(arg)

    def _reject_single_column(self, name: str, node: ast.Call) -> None:
        """拒绝将单列引用误传入多值标量聚合函数的调用。

        Args: name, node。
        """
        if len(node.args) != 1 or not isinstance(node.args[0], ast.Name):
            return
        column = self._placeholders.get(node.args[0].id)
        if column is None:
            return
        if name in _SCALAR_TO_ALL:
            raise FormulaError(
                f"{name}({{{column}}}) 只有一个值，取最值没有意义。"
                f"要对整列聚合请用 {_SCALAR_TO_ALL[name]}({{{column}}})；"
                f"只要最近一段时间请用 {name}_OVER({{{column}}}, '30d')"
            )
        if name in _MULTI_VALUE_AGGS:
            raise FormulaError(
                f"{name}({{{column}}}) 只有一个值，统计量没有意义——"
                f"请把要一起统计的几列都列进来，"
                f"如 {name}({{{column}}}, {{另一列}}, ...)"
            )

    def _column_ref_of(self, node: ast.expr, *, allow_external: bool) -> str:
        """提取列引用实参对应的引用标识。

        Args: node, allow_external。
        """
        if isinstance(node, ast.Name) and node.id in self._placeholders:
            ref = self._placeholders[node.id]
            if not allow_external and split_external(ref) is not None:
                raise FormulaError(
                    f"{{{ref}}} 是跨表引用，不能放在 PREV 里——「上一条」要先"
                    "确定站在对方表的哪一行上。跨表列可以直接参与四则运算，"
                    "也可以放进时间窗 / 整列聚合"
                )
            return ref
        raise FormulaError("该位置必须是列引用，写作 {列key}")


def _iter_ops(node: ast.AST) -> list[ast.AST]:
    """提取挂载在语法节点上的运算符对象列表。

    Args: node。
    """
    if isinstance(node, (ast.BinOp, ast.UnaryOp, ast.BoolOp)):
        return [node.op]
    if isinstance(node, ast.Compare):
        return list(node.ops)
    return []


def _check_arity(name: str, given: int) -> None:
    """校验标量函数的实参个数合法性。

    Args: name, given。
    """
    low, high = SCALAR_FUNCS[name]
    if given < low or (high is not None and given > high):
        expect = f"{low}" if high == low else f"{low}~{high or '不限'}"
        raise FormulaError(f"{name} 需要 {expect} 个参数，实际 {given} 个")
    if name == "IFS" and given % 2 == 0:
        raise FormulaError(
            "IFS 的参数个数必须是奇数：IFS(条件1, 值1, 条件2, 值2, …, 兜底值)"
            f"——实际 {given} 个，末尾缺一个兜底值"
        )


def _const_str_of(node: ast.expr) -> str:
    """提取字符串字面量实参的值。

    Args: node。
    """
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    raise FormulaError("时间窗必须是字符串字面量，如 '1h'")


def _const_steps_of(node: ast.expr) -> int:
    """提取跨行引用函数的步长整数字面量。

    Args: node。
    """
    if (
        isinstance(node, ast.Constant)
        and isinstance(node.value, int)
        and not isinstance(node.value, bool)
    ):
        return node.value
    raise FormulaError("PREV 的第 2 个参数必须是正整数字面量")


def _predict_code_of(node: ast.Call) -> str:
    """校验并提取模型预测函数的模型标识。

    Args: node。
    """
    if not _MIN_PREDICT_ARGS <= len(node.args) <= MAX_PREDICT_ARGS:
        raise FormulaError(
            f"{PREDICT_FUNC} 用法：{PREDICT_FUNC}('模型标识', 实参…)，"
            f"最多 {MAX_PREDICT_ARGS - 1} 个实参"
        )
    code = _const_str_of(node.args[0])
    if not FX_CODE_RE.match(code):
        raise FormulaError("模型标识不合法")
    return code


def _unknown_function(name: str) -> str:
    """构造未知函数名称的错误提示信息。

    Args: name。
    """
    return (
        f"未知函数 '{name}'。可用：{', '.join(sorted(SCALAR_FUNCS))}, "
        f"{PREV_FUNC}, {', '.join(WINDOW_FUNCS)}, {', '.join(ALL_FUNCS)}；"
        "库公式请写作 @公式标识(实参)"
    )


def _require_known(deps: FormulaDeps, known_keys: set[str]) -> None:
    """校验公式引用的本表列是否均已存在。

    Args: deps, known_keys。
    """
    unknown = sorted(deps.referenced_keys - known_keys)
    if unknown:
        raise FormulaError(f"引用了不存在的列：{', '.join(unknown)}")


def _external_placeholders(
    placeholders: dict[str, str],
) -> dict[str, ExternalRef]:
    """筛选并解析占位映射中的跨表列引用。

    Args: placeholders。
    """
    found: dict[str, ExternalRef] = {}
    for name, ref in placeholders.items():
        external = split_external(ref)
        if external is not None:
            found[name] = ExternalRef(table_code=external[0], key=external[1])
    return found
