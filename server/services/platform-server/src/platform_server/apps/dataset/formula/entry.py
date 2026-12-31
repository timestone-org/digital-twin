"""提供公式库条目的参数校验、样例调用拼装与整体验证能力。"""

import re
from dataclasses import replace

from platform_server.apps.dataset.formula.errors import FormulaError
from platform_server.apps.dataset.formula.library import (
    EMPTY_LIBRARY,
    FX_CODE_RE,
    FX_PARAM_KINDS,
    PARAM_COLUMN,
    FormulaLibrary,
    FxEntry,
    FxParam,
)
from platform_server.apps.dataset.formula.parser import parse_formula
from platform_server.apps.dataset.formula.tokens import (
    COLUMN_KEY_RE,
    refs_outside_quotes,
)

_SAMPLE_FALLBACK = 1  # 样例调用缺失默认值时的占位值
# 需字面量或整数参数类的报错匹配模式
_LITERAL_COMPLAINT = re.compile(r"字面量|时间窗|整数")


def sample_call(entry: FxEntry) -> str:
    """根据公式定义拼装对应的样例调用表达式。Args: entry。"""
    args = [_sample_arg(param) for param in entry.params]
    return f"@{entry.code}({', '.join(args)})"


def validate_entry(
    entry: FxEntry, library: FormulaLibrary = EMPTY_LIBRARY
) -> None:
    """校验单条公式库条目及其样例调用是否合法。Args: entry, library。"""
    _check_code(entry.code)
    _check_name(entry.name)
    check_params(entry.params)
    _check_expression(entry.expression)
    referenced = _referenced_names(entry.expression)
    _check_no_stray(entry, referenced)
    _check_all_used(entry, referenced)
    _check_sample_call(entry, library)


def check_params(params: tuple[FxParam, ...]) -> None:
    """校验形参名称、种类与唯一性。Args: params。"""
    seen: set[str] = set()
    for param in params:
        if not COLUMN_KEY_RE.match(param.name):
            raise FormulaError(
                f"形参名 '{param.name}' 不合法：不能为空，且不能含空格、"
                "括号、花括号、引号、逗号、冒号、点号或 @"
            )
        if param.kind not in FX_PARAM_KINDS:
            raise FormulaError(
                f"形参「{param.display}」的种类 '{param.kind}' 未知："
                f"只能是 {'、'.join(FX_PARAM_KINDS)}"
            )
        if param.name in seen:
            raise FormulaError(f"形参名重复：{param.name}")
        seen.add(param.name)


def merged_library(entry: FxEntry, library: FormulaLibrary) -> FormulaLibrary:
    """将条目合并替换进公式库快照。Args: entry, library。"""
    if library.get(entry.code) == entry:
        return library
    kept = [
        item for item in library.entries.values() if item.code != entry.code
    ]
    return FormulaLibrary.of([*kept, entry])


def _sample_arg(param: FxParam) -> str:
    """生成单个形参在样例调用中的实参文本。Args: param。"""
    if param.kind == PARAM_COLUMN:
        return f"{{{param.name}}}"
    given = param.default if param.default is not None else _SAMPLE_FALLBACK
    return repr(given)


def _check_code(code: str) -> None:
    """校验公式标识是否符合命名规则。Args: code。"""
    if not FX_CODE_RE.match(code):
        raise FormulaError(
            f"公式标识 '{code}' 不合法：不能为空，且不能含空格、括号、"
            "花括号、引号、逗号、冒号、点号或 @"
        )


def _check_name(name: str) -> None:
    """校验公式名称非空。Args: name。"""
    if not name.strip():
        raise FormulaError("公式名称不能为空")


def _check_expression(expression: str) -> None:
    """校验公式体非空。Args: expression。"""
    if not expression.strip():
        raise FormulaError("公式体不能为空")


def _referenced_names(expression: str) -> list[str]:
    """提取公式体引号外的全部引用名。Args: expression。"""
    return refs_outside_quotes(expression)


def _check_no_stray(entry: FxEntry, referenced: list[str]) -> None:
    """校验公式体未引用未声明的本表形参。Args: entry, referenced。"""
    declared = {param.name for param in entry.params}
    stray = sorted(
        {
            name
            for name in referenced
            if "." not in name and name not in declared
        }
    )
    if stray:
        raise FormulaError(
            f"公式体引用了未声明的形参：{'、'.join(stray)}"
            "，本表列需声明为形参。跨表取值请填写表编码和列标识"
        )


def _check_all_used(entry: FxEntry, referenced: list[str]) -> None:
    """校验所有已声明形参均在公式体中被引用。Args: entry, referenced。"""
    used = set(referenced)
    idle = [param.display for param in entry.params if param.name not in used]
    if idle:
        raise FormulaError(
            f"形参 {'、'.join(idle)} 在公式体里没被用到"
            "——调用方会被要求填一个不起作用的参数"
        )


def _check_sample_call(entry: FxEntry, library: FormulaLibrary) -> None:
    """通过样例调用校验公式的完整解析合法性。Args: entry, library。"""
    known = {param.name for param in entry.params if param.kind == PARAM_COLUMN}
    draft = entry if entry.is_enabled else replace(entry, is_enabled=True)
    try:
        parse_formula(
            sample_call(entry), known, library=merged_library(draft, library)
        )
    except FormulaError as error:
        raise FormulaError(f"{error}{_default_hint(entry, error)}") from error


def _default_hint(entry: FxEntry, error: FormulaError) -> str:
    """在值形参缺少默认值时生成补充提示文本。Args: entry, error。"""
    if not _LITERAL_COMPLAINT.search(str(error)):
        return ""
    blank = [
        param.display
        for param in entry.params
        if param.kind != PARAM_COLUMN and param.default is None
    ]
    if not blank:
        return ""
    return (
        f"。⚠ 形参 {'、'.join(blank)} 还没有默认值，而默认值就是它在体里那个"
        "位置的唯一声明（时间窗、PREV 的期数只收字面量）——请先把默认值填上"
    )
