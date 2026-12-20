"""提供库公式调用的展开与参数绑定功能。"""

import ast
import copy
from dataclasses import dataclass, field

from platform_server.apps.dataset.formula.errors import FormulaError
from platform_server.apps.dataset.formula.library import (
    EMPTY_LIBRARY,
    MAX_FX_DEPTH,
    MAX_FX_EXPANSIONS,
    PARAM_COLUMN,
    FormulaLibrary,
    FxEntry,
)
from platform_server.apps.dataset.formula.tokens import (
    intern_ref,
    to_expression,
)


@dataclass
class Expansion:
    """维护单次解析期间共享的库公式展开状态。"""

    library: FormulaLibrary = EMPTY_LIBRARY
    placeholders: dict[str, str] = field(default_factory=dict[str, str])
    used: set[str] = field(default_factory=set[str])
    remaining: int = MAX_FX_EXPANSIONS


def expand_macros(
    tree: ast.Expression, codes: dict[str, str], state: Expansion
) -> ast.Expression:
    """展开表达式中的所有库公式调用。

    Args: tree, codes, state。
    """
    tree.body = _Expander(codes, state, ()).visit(tree.body)
    return ast.fix_missing_locations(tree)


class _Expander(ast.NodeTransformer):
    """递归展开表达式中的库公式调用。"""

    def __init__(
        self, codes: dict[str, str], state: Expansion, stack: tuple[str, ...]
    ) -> None:
        """初始化展开器的占位映射、展开状态与调用链。

        Args: codes, state, stack。
        """
        self._codes = codes
        self._state = state
        self._stack = stack

    def visit_Call(self, node: ast.Call) -> ast.AST:
        """展开单个调用节点中的库公式引用。

        Args: node。
        """
        node.args = [self.visit(arg) for arg in node.args]
        code = self._code_of(node)
        if code is None:
            return node
        entry = _require_entry(code, self._state.library)
        self._state.used.add(code)
        _check_call(entry, node, self._state.placeholders)
        self._guard(code)
        return self._inline(entry, node.args)

    def _code_of(self, node: ast.Call) -> str | None:
        """解析调用节点对应的库公式标识。

        Args: node。
        """
        if not isinstance(node.func, ast.Name):
            return None
        return self._codes.get(node.func.id)

    def _guard(self, code: str) -> None:
        """校验库公式调用的循环引用、嵌套深度与展开次数上限。

        Args: code。
        """
        if code in self._stack:
            chain = " → ".join([*self._stack, code])
            raise FormulaError(f"库公式互相调用成环：{chain}")
        if len(self._stack) >= MAX_FX_DEPTH:
            raise FormulaError(
                f"库公式嵌套超过 {MAX_FX_DEPTH} 层，请把中间口径拆成台账里的"
                "一列"
            )
        self._state.remaining -= 1
        if self._state.remaining < 0:
            raise FormulaError(
                f"一条公式最多展开 {MAX_FX_EXPANSIONS} 次库公式调用，"
                "请把重复的部分拆成台账里的一列"
            )

    def _inline(self, entry: FxEntry, args: list[ast.expr]) -> ast.AST:
        """内联展开指定库公式及其嵌套调用。

        Args: entry, args。
        """
        body, body_placeholders, body_codes = _parse_body(entry)
        binding = self._bind(entry, args, body_placeholders)
        bound = _ParamSubstituter(binding).visit(body)
        return _Expander(
            body_codes, self._state, (*self._stack, entry.code)
        ).visit(bound)

    def _bind(
        self,
        entry: FxEntry,
        args: list[ast.expr],
        body_placeholders: dict[str, str],
    ) -> dict[str, ast.expr]:
        """构建库公式体占位符到实参表达式的绑定映射。

        Args: entry, args, body_placeholders。
        """
        declared = {
            param.name: arg
            for param, arg in zip(entry.params, args, strict=True)
        }
        binding: dict[str, ast.expr] = {}
        for slot, ref_key in body_placeholders.items():
            given = declared.get(ref_key)
            if given is not None:
                binding[slot] = given
                continue
            binding[slot] = ast.Name(
                id=intern_ref(ref_key, self._state.placeholders),
                ctx=ast.Load(),
            )
        return binding


class _ParamSubstituter(ast.NodeTransformer):
    """替换库公式体中的形参占位符为实参副本。"""

    def __init__(self, binding: dict[str, ast.expr]) -> None:
        """初始化形参替换映射。

        Args: binding。
        """
        self._binding = binding

    def visit_Name(self, node: ast.Name) -> ast.AST:
        """将命中的占位符节点替换为对应实参副本。

        Args: node。
        """
        replacement = self._binding.get(node.id)
        if replacement is None:
            return node
        return copy.deepcopy(replacement)


def _require_entry(code: str, library: FormulaLibrary) -> FxEntry:
    """按标识获取可用的库公式条目。

    Args: code, library。
    """
    entry = library.get(code)
    if entry is None:
        known = [item.code for item in library.enabled_entries()]
        hint = f"可用：{'、'.join(known)}" if known else "公式库当前是空的"
        raise FormulaError(f"公式库里没有 '{code}'。{hint}")
    if not entry.is_enabled:
        raise FormulaError(
            f"库公式 '{code}' 已停用——启用它，或把这一列改成别的算法"
        )
    return entry


def _check_call(
    entry: FxEntry, node: ast.Call, placeholders: dict[str, str]
) -> None:
    """校验库公式调用的参数数量与列参数形式。

    Args: entry, node, placeholders。
    """
    if node.keywords:
        raise FormulaError("函数不支持关键字参数")
    if len(node.args) != entry.arity:
        raise FormulaError(
            f"{entry.signature()} 需要 {entry.arity} 个参数，"
            f"实际 {len(node.args)} 个"
        )
    for position, (param, arg) in enumerate(
        zip(entry.params, node.args, strict=True), start=1
    ):
        if param.kind != PARAM_COLUMN:
            continue
        if not (isinstance(arg, ast.Name) and arg.id in placeholders):
            raise FormulaError(
                f"@{entry.code} 的第 {position} 个参数「{param.display}」"
                "必须是列引用，写作 {列key}"
            )


def _parse_body(
    entry: FxEntry,
) -> tuple[ast.expr, dict[str, str], dict[str, str]]:
    """解析库公式表达式体及其占位信息。

    Args: entry。
    """
    try:
        tree, placeholders, codes = to_expression(entry.expression)
    except FormulaError as error:
        raise FormulaError(f"库公式 '{entry.code}' 有误：{error}") from error
    return tree.body, placeholders, codes
