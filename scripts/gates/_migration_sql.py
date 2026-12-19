"""迁移闸用到的 SQL 文本判定：f-string 取文本、建表与非并发索引识别。"""

from __future__ import annotations

import ast
import re
from collections.abc import Callable

# f-string 里的插值在判定时换成这个占位，让 `UPDATE {表} SET` 仍长得像 SQL
SQL_PLACEHOLDER = "x"
# 手写 SQL 里加约束的那一句；取出约束种类与其后的全部文字
RAW_ADD_CONSTRAINT = re.compile(
    r"\bADD\s+CONSTRAINT\s+[\w\"]+\s+(CHECK|FOREIGN\s+KEY|UNIQUE)\b(.*)",
    re.IGNORECASE | re.DOTALL,
)
RAW_ALTER_TABLE = re.compile(
    r"\bALTER\s+TABLE\s+(?:ONLY\s+)?([\w\".]+)", re.IGNORECASE
)
RAW_CREATE_TABLE = re.compile(
    r"\bCREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+)?TABLE\s+"
    r"(?:IF\s+NOT\s+EXISTS\s+)?([\w\".]+)",
    re.IGNORECASE,
)
RAW_CREATE_INDEX = re.compile(
    r"\bCREATE\s+(?:UNIQUE\s+)?INDEX\b(?P<rest>[^;]*)",
    re.IGNORECASE | re.DOTALL,
)
RAW_INDEX_ON = re.compile(r"\bON\s+(?:ONLY\s+)?([\w\".]+)", re.IGNORECASE)
CONCURRENT_KEYWORD = re.compile(r"^\s*CONCURRENTLY\b", re.IGNORECASE)


def _bare_table(identifier: str) -> str:
    return identifier.rsplit(".", maxsplit=1)[-1].strip('"')


def sql_text(
    node: ast.expr | None,
    *,
    resolve: Callable[[str], str | None] | None = None,
) -> str | None:
    """`op.execute` 的实参取成 SQL 文本；f-string 优先解析常量，否则用占位。

    ⚠ 只看字面量的话，一条 `f"UPDATE {表} SET …"` 整句漏判。
    Args: node, resolve（可选的模块级常量名解析器）。
    """
    if isinstance(node, ast.Constant):
        return node.value if isinstance(node.value, str) else None
    if not isinstance(node, ast.JoinedStr):
        return None
    parts: list[str] = []
    for part in node.values:
        if isinstance(part, ast.Constant):
            parts.append(str(part.value))
        elif (
            resolve is not None
            and isinstance(part, ast.FormattedValue)
            and isinstance(part.value, ast.Name)
            and (resolved := resolve(part.value.id)) is not None
        ):
            parts.append(resolved)
        else:
            parts.append(SQL_PLACEHOLDER)
    return "".join(parts)


def created_sql_tables(text: str) -> set[str]:
    """从手写 SQL 中提取本次 `CREATE TABLE` 新建的裸表名。Args: text。"""
    return {
        _bare_table(match.group(1)) for match in RAW_CREATE_TABLE.finditer(text)
    }


def non_concurrent_index_tables(text: str, fresh: set[str]) -> list[str]:
    """返回手写 SQL 中在存量表上未加 CONCURRENTLY 的建索引目标表名。

    Args: text, fresh（本次新建的表）。
    """
    found: list[str] = []
    for match in RAW_CREATE_INDEX.finditer(text):
        rest = match.group("rest")
        if CONCURRENT_KEYWORD.match(rest) is not None:
            continue
        target = RAW_INDEX_ON.search(rest)
        table = _bare_table(target.group(1)) if target is not None else ""
        if table and table in fresh:
            continue
        found.append(table or "<unknown>")
    return found


def one_step_sql(text: str, fresh: set[str]) -> bool:
    """手写的 `ADD CONSTRAINT` 是不是在存量表上一步到位。

    Args: text, fresh（本次新建的表）。
    """
    added = RAW_ADD_CONSTRAINT.search(text)
    if added is None:
        return False
    table = RAW_ALTER_TABLE.search(text)
    if table is not None and _bare_table(table.group(1)) in fresh:
        return False
    rest = added.group(2).upper()
    if added.group(1).upper() == "UNIQUE":
        return "USING INDEX" not in rest
    return "NOT VALID" not in rest
