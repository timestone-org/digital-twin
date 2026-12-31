"""将已解析公式转换为供展示与校对的记号树及纯文本。"""

import ast
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from platform_server.apps.dataset.formula.errors import FormulaError
from platform_server.apps.dataset.formula.parser import (
    call_name,
    collect_arms,
    const_value,
    name_ref,
)
from platform_server.apps.dataset.formula.refs import (
    ExternalRef,
    ParsedFormula,
    WindowSpecKey,
)
from platform_server.apps.dataset.formula.signatures import (
    ALL_FUNCS,
    PREV_FUNC,
    WINDOW_FUNCS,
)
from platform_server.apps.dataset.formula.tokens import split_external
from platform_server.apps.dataset.formula.windows import (
    WindowSpec,
    parse_complete_window,
    parse_window,
)

NotationNode = dict[str, Any]

_BIN_SYMBOLS: dict[type[ast.operator], str] = {  # 二元运算符展示符号映射
    ast.Add: "+",
    ast.Sub: "−",
    ast.Mult: "×",
    ast.Mod: "mod",
    ast.FloorDiv: "整除",
}
_NON_ASSOCIATIVE_MUL = ("mod", "整除")  # 非结合的乘除档运算符
_CMP_SYMBOLS: dict[type[ast.cmpop], str] = {  # 比较运算符展示符号映射
    ast.Eq: "=",
    ast.NotEq: "≠",
    ast.Lt: "<",
    ast.LtE: "≤",
    ast.Gt: ">",
    ast.GtE: "≥",
}
_AGG_SYMBOLS = {  # 聚合函数展示符号映射
    "SUM_OVER": "Σ",
    "SUM_COMPLETE_OVER": "Σ完整",
    "AVG_OVER": "avg",
    "MIN_OVER": "min",
    "MAX_OVER": "max",
    "COUNT_OVER": "count",
    "FIRST_OVER": "first",
    "LAST_OVER": "last",
    "ALL_ZERO_OVER": "全为零",
    "SUM_ALL": "Σ",
    "AVG_ALL": "avg",
    "MIN_ALL": "min",
    "MAX_ALL": "max",
    "COUNT_ALL": "count",
}
_FN_LABELS = {  # 标量函数中文名称映射
    "ABS": "绝对值",
    "ROUND": "四舍五入",
    "CEIL": "向上取整",
    "FLOOR": "向下取整",
    "TRUNC": "截断取整",
    "SIGN": "取符号",
    "MOD": "取余",
    "CLAMP": "夹在区间内",
    "HYPOT": "直角边求斜边",
    "LN": "自然对数",
    "LOG10": "常用对数",
    "LOG2": "二进制对数",
    "LOG": "对数",
    "EXP": "e 的幂",
    "SIN": "正弦",
    "COS": "余弦",
    "TAN": "正切",
    "ASIN": "反正弦",
    "ACOS": "反余弦",
    "ATAN": "反正切",
    "ATAN2": "两参反正切",
    "SINH": "双曲正弦",
    "COSH": "双曲余弦",
    "TANH": "双曲正切",
    "DEGREES": "弧度转角度",
    "RADIANS": "角度转弧度",
    "PI": "圆周率",
    "E": "自然常数",
    "MIN": "最小值",
    "MAX": "最大值",
    "SUM": "求和",
    "AVG": "平均",
    "MEDIAN": "中位数",
    "STDEV": "标准差",
    "VAR": "方差",
    "VARP": "总体方差",
    "COALESCE": "取第一个非空",
    "NOT": "取非",
    "ISBLANK": "是否为空",
    "AND": "且",
    "OR": "或",
}

_PREV_WITH_STEPS = 2  # 包含步长参数时的 PREV 实参数

_PREC_LOGIC = 1  # 逻辑合取析取优先级
_PREC_NOT = 2  # 逻辑取非优先级
_PREC_CMP = 3  # 比较运算优先级
_PREC_ADD = 4  # 加减运算优先级
_PREC_MUL = 5  # 乘除取余优先级
_PREC_UNARY = 6  # 一元正负优先级
_PREC_POW = 7  # 幂运算优先级
_PREC_ATOM = 9  # 自带分组的原子节点优先级


@dataclass(frozen=True)
class ColumnLabel:
    """表示渲染列引用所需的名称与单位信息。"""

    name: str
    unit: str | None = None


@dataclass(frozen=True)
class TableLabels:
    """表示渲染跨表引用所需的表名与列展示信息。"""

    name: str
    columns: Mapping[str, ColumnLabel] = field(
        default_factory=dict[str, ColumnLabel]
    )


def to_notation(
    parsed: ParsedFormula,
    columns: Mapping[str, ColumnLabel] | None = None,
    tables: Mapping[str, TableLabels] | None = None,
) -> NotationNode:
    """将已解析的公式转换为记号树。

    Args: parsed, columns, tables。
    """
    return _Builder(parsed, columns or {}, tables or {}).build()


class _Builder:
    """负责将公式语法树构造为记号树。"""

    def __init__(
        self,
        parsed: ParsedFormula,
        columns: Mapping[str, ColumnLabel],
        tables: Mapping[str, TableLabels],
    ) -> None:
        """初始化记号树构造器所需的公式与展示标签。

        Args: parsed, columns, tables。
        """
        self._parsed = parsed
        self._columns = columns
        self._tables = tables

    def build(self) -> NotationNode:
        """生成整条公式对应的记号树根节点。"""
        return self.visit(self._parsed.tree.body)

    def visit(self, node: ast.expr) -> NotationNode:
        """将单个表达式节点转换为记号节点。

        Args: node。
        """
        if isinstance(node, ast.Constant):
            return _constant(node.value)
        if isinstance(node, ast.Name):
            return self._column(self._parsed.placeholders[node.id])
        if isinstance(node, ast.Call):
            return self._call(node)
        return self._operator(node)

    def _operator(self, node: ast.expr) -> NotationNode:
        """转换各类运算符及条件表达式节点。

        Args: node。
        """
        if isinstance(node, ast.BinOp):
            return self._binop(node)
        if isinstance(node, ast.UnaryOp):
            return self._unaryop(node)
        if isinstance(node, ast.BoolOp):
            return self._boolop(node)
        if isinstance(node, ast.Compare):
            return self._compare(node)
        if isinstance(node, ast.IfExp):
            return self._cases(node)
        raise FormulaError(f"无法渲染的表达式：{type(node).__name__}")

    def _column(self, key: str) -> NotationNode:
        """生成本表或跨表列引用记号节点。

        Args: key。
        """
        external = split_external(key)
        if external is not None:
            return self._external(
                ExternalRef(table_code=external[0], key=external[1])
            )
        label = self._columns.get(key)
        return {
            "t": "col",
            "name": label.name if label is not None else key,
            "unit": label.unit if label is not None else None,
            "key": key,
        }

    def _external(self, ref: ExternalRef) -> NotationNode:
        """生成跨表列引用记号节点。

        Args: ref。
        """
        table = self._tables.get(ref.table_code)
        label = table.columns.get(ref.key) if table is not None else None
        return {
            "t": "ext",
            "table": table.name if table is not None else ref.table_code,
            "table_code": ref.table_code,
            "name": label.name if label is not None else ref.key,
            "unit": label.unit if label is not None else None,
            "key": ref.key,
        }

    def _binop(self, node: ast.BinOp) -> NotationNode:
        """生成二元运算、分式或幂运算记号节点。

        Args: node。
        """
        if isinstance(node.op, ast.Div):
            return {
                "t": "frac",
                "num": self.visit(node.left),
                "den": self.visit(node.right),
            }
        if isinstance(node.op, ast.Pow):
            return _power(
                _wrap(self.visit(node.left), _PREC_POW), self.visit(node.right)
            )
        symbol = _BIN_SYMBOLS.get(type(node.op))
        if symbol is None:  # pragma: no cover - 解析期白名单已拦
            raise FormulaError(f"无法渲染的运算符 {type(node.op).__name__}")
        prec = _PREC_ADD if symbol in ("+", "−") else _PREC_MUL
        right = self.visit(node.right)
        return {
            "t": "bin",
            "op": symbol,
            "l": _wrap(self.visit(node.left), prec),
            "r": _wrap(right, prec + _right_tightening(symbol, right)),
        }

    def _unaryop(self, node: ast.UnaryOp) -> NotationNode:
        """生成一元运算记号节点。

        Args: node。
        """
        if isinstance(node.op, ast.Not):
            return {"t": "not", "x": _wrap(self.visit(node.operand), _PREC_CMP)}
        inner = _wrap(self.visit(node.operand), _PREC_UNARY)
        if isinstance(node.op, ast.USub):
            return {"t": "neg", "x": inner}
        return inner

    def _boolop(self, node: ast.BoolOp) -> NotationNode:
        """生成逻辑合取或析取记号节点。

        Args: node。
        """
        return {
            "t": "logic",
            "op": "且" if isinstance(node.op, ast.And) else "或",
            "args": [
                _wrap(self.visit(value), _PREC_NOT) for value in node.values
            ],
        }

    def _compare(self, node: ast.Compare) -> NotationNode:
        """生成比较或链式比较记号节点。

        Args: node。
        """
        links: list[NotationNode] = []
        left = node.left
        for operator, right in zip(node.ops, node.comparators, strict=True):
            symbol = _CMP_SYMBOLS.get(type(operator))
            if symbol is None:  # pragma: no cover - 解析期白名单已拦
                raise FormulaError(
                    f"无法渲染的比较符 {type(operator).__name__}"
                )
            links.append(
                {
                    "t": "cmp",
                    "op": symbol,
                    "l": _wrap(self.visit(left), _PREC_ADD),
                    "r": _wrap(self.visit(right), _PREC_ADD),
                }
            )
            left = right
        if len(links) == 1:
            return links[0]
        return {"t": "logic", "op": "且", "args": links}

    def _cases(self, node: ast.expr) -> NotationNode:
        """生成分段分支记号节点。

        Args: node。
        """
        arms: list[tuple[ast.expr, ast.expr]] = []
        otherwise = collect_arms(node, arms)
        if not arms:
            raise FormulaError("分支公式摊不开，无法渲染成分段式")
        return {
            "t": "cases",
            "arms": [
                {
                    "t": "arm",
                    "cond": self.visit(cond),
                    "then": self.visit(value),
                }
                for cond, value in arms
            ],
            "else": self.visit(otherwise),
        }

    def _call(self, node: ast.Call) -> NotationNode:
        """生成函数调用对应的记号节点。

        Args: node。
        """
        name = call_name(node)
        if name == PREV_FUNC:
            key = self._parsed.placeholders[name_ref(node.args[0])]
            steps = (
                const_value(node.args[1])
                if len(node.args) == _PREV_WITH_STEPS
                else 1
            )
            return {"t": "prev", "x": self._column(key), "n": int(steps)}
        if name in WINDOW_FUNCS or name in ALL_FUNCS:
            return self._aggregate(name, node)
        if name == "SQRT":
            return {"t": "sqrt", "x": self.visit(node.args[0])}
        if name == "POW":
            return _power(
                _wrap(self.visit(node.args[0]), _PREC_POW),
                self.visit(node.args[1]),
            )
        if name in ("IF", "IFS"):
            return self._cases(node)
        return {
            "t": "fn",
            "name": name,
            "label": _FN_LABELS.get(name, name),
            "args": [self.visit(arg) for arg in node.args],
        }

    def _aggregate(self, name: str, node: ast.Call) -> NotationNode:
        """生成时间窗或整列聚合记号节点。

        Args: name, node。
        """
        key = self._parsed.placeholders[name_ref(node.args[0])]
        spec = _window_of(name, node, self._parsed.window_specs)
        return {
            "t": "agg",
            "sym": _AGG_SYMBOLS[name],
            "label": _agg_label(spec),
            "func": name,
            "window": spec.literal if spec is not None else None,
            "x": self._column(key),
        }


def _window_of(
    name: str,
    node: ast.Call,
    window_specs: Mapping[WindowSpecKey, WindowSpec] | None = None,
) -> WindowSpec | None:
    """解析聚合调用的时间窗规格。

    Args: name, node, window_specs。
    """
    if name not in WINDOW_FUNCS:
        return None
    literal = str(const_value(node.args[1]))
    step: object = (
        const_value(node.args[2]) if name == "SUM_COMPLETE_OVER" else None
    )
    if window_specs is not None:
        cached = window_specs.get((name, literal, step))
        if cached is not None:
            return cached
    if name == "SUM_COMPLETE_OVER":
        return parse_complete_window(literal, step)
    return parse_window(literal)


def _agg_label(spec: WindowSpec | None) -> str:
    """生成聚合记号的下标说明文案。

    Args: spec。
    """
    if spec is None:
        return "全表"
    if spec.step_s is not None:
        return f"{spec.label}（每 {spec.step_s} 秒一格）"
    return spec.label if spec.is_today else f"近 {spec.label}"


def _constant(value: object) -> NotationNode:
    """生成字面量值对应的记号节点。

    Args: value。
    """
    if isinstance(value, bool):
        return {"t": "text", "v": "是" if value else "否", "raw": value}
    if value is None:
        return {"t": "text", "v": "空", "raw": None}
    if isinstance(value, str):
        return {"t": "text", "v": value}
    if isinstance(value, float) and value.is_integer():
        return {"t": "num", "v": str(int(value))}
    return {"t": "num", "v": str(value)}


def _power(base: NotationNode, exponent: NotationNode) -> NotationNode:
    """构造幂运算记号节点。

    Args: base, exponent。
    """
    return {"t": "pow", "base": base, "exp": exponent}


def _right_tightening(symbol: str, right: NotationNode) -> int:
    """计算右操作数所需的额外优先级提升级数。

    Args: symbol, right。
    """
    if symbol == "−" or symbol in _NON_ASSOCIATIVE_MUL:
        return 1
    is_loose = (
        right.get("t") == "bin" and right.get("op") in _NON_ASSOCIATIVE_MUL
    )
    return 1 if symbol == "×" and is_loose else 0


_NODE_PREC = {  # 记号节点类型优先级映射
    "logic": _PREC_LOGIC,
    "not": _PREC_NOT,
    "cmp": _PREC_CMP,
    "neg": _PREC_UNARY,
    "pow": _PREC_POW,
}


def _prec(node: NotationNode) -> int:
    """返回记号节点对应的运算优先级。

    Args: node。
    """
    kind = node.get("t")
    if kind == "bin":
        return _PREC_ADD if node["op"] in ("+", "−") else _PREC_MUL
    return _NODE_PREC.get(str(kind), _PREC_ATOM)


def _wrap(node: NotationNode, min_prec: int) -> NotationNode:
    """按最小优先级要求为记号节点补加括号包裹。

    Args: node, min_prec。
    """
    return node if _prec(node) >= min_prec else {"t": "paren", "x": node}


def to_plain_text(node: NotationNode) -> str:
    """将记号树转换为单行纯文本描述。

    Args: node。
    """
    render = _PLAIN.get(str(node.get("t")))
    if render is None:
        return "?"
    try:
        return render(node)
    except (KeyError, TypeError, IndexError):
        return "?"


def _operand(node: NotationNode) -> str:
    """将记号节点渲染为算式中的操作数文本。

    Args: node。
    """
    inner = to_plain_text(node)
    return f"({inner})" if node.get("t") == "cases" else inner


def _side(node: NotationNode, min_prec: int) -> str:
    """按优先级要求将节点渲染为线性操作数文本。

    Args: node, min_prec。
    """
    text = _operand(node)
    if node.get("t") in ("paren", "cases"):
        return text
    prec = _PREC_MUL if node.get("t") == "frac" else _prec(node)
    return text if prec >= min_prec else f"({text})"


def _plain_bin(node: NotationNode) -> str:
    """将二元运算节点渲染为单行文本。

    Args: node。
    """
    right: NotationNode = node["r"]
    tighter = node["op"] in _NON_ASSOCIATIVE_MUL
    rendered = _side(right, _PREC_MUL + 1) if tighter else _operand(right)
    return f"{_operand(node['l'])} {node['op']} {rendered}"


def _plain_cases(node: NotationNode) -> str:
    """将分段函数节点渲染为单行文本。

    Args: node。
    """
    arms = "，".join(to_plain_text(arm) for arm in node["arms"])
    return f"{arms}，否则 {_operand(node['else'])}"


def _plain_prev(node: NotationNode) -> str:
    """将跨行引用节点渲染为单行文本。

    Args: node。
    """
    suffix = "" if node["n"] == 1 else f" 第{node['n']}条"
    return f"上一条的 {_operand(node['x'])}{suffix}"


_PLAIN: dict[str, Callable[[NotationNode], str]] = {  # 记号类型纯文本渲染器映射
    "col": lambda node: str(node["name"]),
    "ext": lambda node: f"{node['table']}·{node['name']}",
    "num": lambda node: str(node["v"]),
    "text": lambda node: str(node["v"]),
    "paren": lambda node: f"({_operand(node['x'])})",
    "frac": lambda node: (
        f"{_side(node['num'], _PREC_MUL)} ÷ {_side(node['den'], _PREC_MUL + 1)}"
    ),
    "bin": _plain_bin,
    "cmp": lambda node: (
        f"{_operand(node['l'])} {node['op']} {_operand(node['r'])}"
    ),
    "logic": lambda node: f" {node['op']} ".join(
        _operand(arg) for arg in node["args"]
    ),
    "neg": lambda node: f"−{_operand(node['x'])}",
    "not": lambda node: f"非 {_operand(node['x'])}",
    "pow": lambda node: (
        f"{_side(node['base'], _PREC_POW)}^{_operand(node['exp'])}"
    ),
    "sqrt": lambda node: f"√({_operand(node['x'])})",
    "prev": _plain_prev,
    "agg": lambda node: (
        f"{node['label']}的 {node['sym']}({_operand(node['x'])})"
    ),
    "fn": lambda node: (
        f"{node['label']}({'，'.join(_operand(arg) for arg in node['args'])})"
    ),
    "arm": lambda node: (
        f"若 {_operand(node['cond'])} 则 {_operand(node['then'])}"
    ),
    "cases": _plain_cases,
}
