"""提供公式文本的引用与库公式调用预解析及表达式解析能力。"""

import ast
import re
from collections.abc import Callable

from platform_server.apps.dataset.formula.errors import FormulaError

COLUMN_REF_RE = re.compile(r"\{([^{}]*)\}")  # 列引用匹配模式
# 列标识合法性模式
COLUMN_KEY_RE = re.compile(r"^[^\s@{}:,.'\"()\[\]]{1,64}$")
# 跨表列引用匹配模式
EXTERNAL_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9_-]*)\.(.+)$")
# 库公式调用匹配模式
FX_CALL_RE = re.compile(r"@([^\s@{}()\[\],:.'\"]+)\s*\(")
# 字符串字面量匹配模式
_STRING_RE = re.compile(r"'(?:[^'\\]|\\.)*'|\"(?:[^\"\\]|\\.)*\"")

_REF_PLACEHOLDER_FMT = "_c{}_"  # 列引用占位符模板
_SYNTAX_HINTS = (  # 语法错误提示映射
    ("was never closed", "括号没有闭合，缺少配对的右括号"),
    ("unmatched", "多了一个右括号，找不到与它配对的左括号"),
    ("does not match opening", "括号不配对，左右括号的种类不一致"),
    ("unterminated string", "引号没有闭合"),
    ("unexpected EOF", "公式没写完"),
)
# 兜底语法错误提示
_SYNTAX_FALLBACK = "写法有误，请检查括号、逗号与运算符是否完整"
_FX_PLACEHOLDER_FMT = "_fx{}_"  # 库公式占位符模板
_MISSING_PARENS = (  # 缺少调用括号的错误提示
    "调用库公式要带括号，写作 @公式标识(实参)；零参公式也要写成 @公式标识()"
)


def substitute_macros(source: str) -> tuple[str, dict[str, str]]:
    """将库公式调用替换为占位函数名并返回映射表。

    Args: source。
    """
    codes: dict[str, str] = {}
    seen: dict[str, str] = {}

    def rewrite(found: re.Match[str]) -> str:
        """生成并记录单个库公式调用的占位名。

        Args: found。
        """
        code = found.group(1)
        if code not in seen:
            name = _FX_PLACEHOLDER_FMT.format(len(seen))
            seen[code] = name
            codes[name] = code
        return f"{seen[code]}("

    substituted = _replace_outside_quotes(source, FX_CALL_RE, rewrite)
    if _has_outside_quotes(substituted, "@"):
        raise FormulaError(_MISSING_PARENS)
    return substituted, codes


def substitute_refs(source: str) -> tuple[str, dict[str, str]]:
    """将列引用替换为占位标识符并返回映射表。

    Args: source。
    """
    placeholders: dict[str, str] = {}
    seen: dict[str, str] = {}

    def rewrite(found: re.Match[str]) -> str:
        """校验并生成单个列引用的占位名。

        Args: found。
        """
        key = _checked_key(found.group(1).strip())
        if key not in seen:
            name = _REF_PLACEHOLDER_FMT.format(len(seen))
            seen[key] = name
            placeholders[name] = key
        return seen[key]

    return _replace_outside_quotes(source, COLUMN_REF_RE, rewrite), placeholders


def to_expression(
    source: str,
) -> tuple[ast.Expression, dict[str, str], dict[str, str]]:
    """将公式文本解析为表达式语法树及占位映射表。

    Args: source。
    """
    substituted, codes = substitute_macros(source)
    substituted, placeholders = substitute_refs(substituted)
    try:
        tree = ast.parse(substituted, mode="eval")
    except SyntaxError as error:
        raise FormulaError(f"公式语法错误：{_syntax_hint(error)}") from error
    except RecursionError as error:
        raise FormulaError("公式嵌套过深，请拆成多列分步计算") from error
    return tree, placeholders, codes


def _syntax_hint(error: SyntaxError) -> str:
    """将底层语法错误消息映射为中文提示。

    Args: error。
    """
    message = error.msg or ""
    for fragment, hint in _SYNTAX_HINTS:
        if fragment in message:
            return hint
    return _SYNTAX_FALLBACK


def intern_ref(key: str, placeholders: dict[str, str]) -> str:
    """将引用原文登记到占位映射并返回对应占位符。

    Args: key, placeholders。
    """
    for name, existing in placeholders.items():
        if existing == key:
            return name
    index = len(placeholders)
    name = _REF_PLACEHOLDER_FMT.format(index)
    while name in placeholders:
        index += 1
        name = _REF_PLACEHOLDER_FMT.format(index)
    placeholders[name] = key
    return name


def split_external(key: str) -> tuple[str, str] | None:
    """拆分跨表引用为表编码与列标识，本表引用返回空值。

    Args: key。
    """
    found = EXTERNAL_RE.match(key)
    return None if found is None else (found.group(1), found.group(2))


def _checked_key(key: str) -> str:
    """校验列引用原文合法性并原样返回。

    Args: key。
    """
    if not key:
        raise FormulaError("列引用 {} 里的列名不能为空")
    external = split_external(key)
    if external is not None:
        if not COLUMN_KEY_RE.match(external[1]):
            raise FormulaError(
                f"跨表引用 {{{key}}} 里的列标识不合法：不能含空格、引号、"
                "冒号、逗号、点号或括号"
            )
        return key
    if not COLUMN_KEY_RE.match(key):
        raise FormulaError(
            f"列引用 {{{key}}} 不合法：列标识不能含空格、引号、冒号、"
            "逗号、点号或括号"
        )
    return key


def _quoted_spans(source: str) -> list[tuple[int, int]]:
    """返回文本中所有字符串字面量的起止区间。

    Args: source。
    """
    return [
        (found.start(), found.end()) for found in _STRING_RE.finditer(source)
    ]


def _is_inside(position: int, spans: list[tuple[int, int]]) -> bool:
    """判断给定位置是否落在任一字符串区间内。

    Args: position, spans。
    """
    return any(start <= position < end for start, end in spans)


def refs_outside_quotes(source: str) -> list[str]:
    """提取引号之外按出现顺序排列的列引用名称。

    Args: source。
    """
    spans = _quoted_spans(source)
    return [
        found.group(1).strip()
        for found in COLUMN_REF_RE.finditer(source)
        if not _is_inside(found.start(), spans)
    ]


def _replace_outside_quotes(
    source: str,
    pattern: re.Pattern[str],
    rewrite: Callable[[re.Match[str]], str],
) -> str:
    """按匹配模式替换引号之外的片段。

    Args: source, pattern, rewrite。
    """
    spans = _quoted_spans(source)
    pieces: list[str] = []
    cursor = 0
    for found in pattern.finditer(source):
        if _is_inside(found.start(), spans):
            continue
        pieces.append(source[cursor : found.start()])
        pieces.append(rewrite(found))
        cursor = found.end()
    pieces.append(source[cursor:])
    return "".join(pieces)


def _has_outside_quotes(source: str, needle: str) -> bool:
    """判断引号之外是否包含指定字符。

    Args: source, needle。
    """
    spans = _quoted_spans(source)
    return any(
        not _is_inside(position, spans)
        for position, char in enumerate(source)
        if char == needle
    )
