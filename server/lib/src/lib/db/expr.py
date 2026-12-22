"""提供跨关系型数据库方言的可移植查询表达式辅助函数。"""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime
from typing import Any
from typing import cast as typing_cast

from sqlalchemy import JSON, String, case, cast, func, literal, text
from sqlalchemy.dialects import postgresql as pg_dialect
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql import ColumnElement, SQLColumnExpression
from sqlalchemy.sql.compiler import SQLCompiler
from sqlalchemy.sql.functions import FunctionElement

from lib.db.like import LIKE_ESCAPE, escape_like
from lib.db.types import utc_datetime


def _mysql_json_path(keys: Sequence[str]) -> str:
    """将键路径编码为转义安全的 MySQL JSON 路径表达式。

    Args: keys。
    """
    return "$" + "".join(
        f".{json.dumps(key, ensure_ascii=False)}" for key in keys
    )


def ilike_ci(
    column: SQLColumnExpression[str] | SQLColumnExpression[str | None],
    pattern: str,
    *,
    escape: str = LIKE_ESCAPE,
) -> ColumnElement[bool]:
    """构造跨方言大小写不敏感 LIKE 匹配条件。

    Args: column, pattern, escape。
    """
    return func.lower(column).like(pattern.lower(), escape=escape)


def icontains_ci(
    column: SQLColumnExpression[str] | SQLColumnExpression[str | None],
    keyword: str,
    *,
    escape: str = LIKE_ESCAPE,
) -> ColumnElement[bool]:
    """构造跨方言大小写不敏感子串包含条件。

    Args: column, keyword, escape。
    """
    escaped = escape_like(keyword, escape=escape)
    return ilike_ci(column, f"%{escaped}%", escape=escape)


def count_where(condition: SQLColumnExpression[bool]) -> ColumnElement[int]:
    """构造跨方言条件计数聚合表达式。

    Args: condition。
    """
    return func.coalesce(func.sum(case((condition, 1), else_=0)), 0)


def nulls_first(
    column: SQLColumnExpression[Any], *, dialect_name: str
) -> tuple[ColumnElement[Any], ...]:
    """返回跨方言的空值前置升序排序子句。

    Args: column, dialect_name。
    """
    if dialect_name == "postgresql":
        return (column.asc().nulls_first(),)
    if dialect_name in {"mysql", "mariadb", "sqlite"}:
        return (column.asc(),)
    return (column.is_not(None).asc(), column.asc())


def nulls_last(
    column: SQLColumnExpression[Any], *, dialect_name: str
) -> tuple[ColumnElement[Any], ...]:
    """返回跨方言的空值后置降序排序子句。

    Args: column, dialect_name。
    """
    if dialect_name == "postgresql":
        return (column.desc().nulls_last(),)
    if dialect_name in {"mysql", "mariadb", "sqlite"}:
        return (column.desc(),)
    return (column.is_(None).asc(), column.desc())


def json_text(
    column: SQLColumnExpression[Any], *keys: str, dialect_name: str
) -> ColumnElement[str | None]:
    """构造跨方言 JSON 路径文本提取表达式，JSON null 统一映射为 SQL NULL。

    Args: column, keys, dialect_name。
    """
    if dialect_name == "postgresql":
        node: Any = cast(column, pg_dialect.JSONB())
        for key in keys:
            node = node[key]
        return typing_cast(
            "ColumnElement[str | None]", cast(node.astext, String)
        )
    path = _mysql_json_path(keys)
    extracted = func.json_extract(column, path)
    return typing_cast(
        "ColumnElement[str | None]",
        case(
            (
                func.json_type(extracted) == text("'NULL' COLLATE utf8mb4_bin"),
                None,
            ),
            else_=func.json_unquote(extracted).collate("utf8mb4_0900_bin"),
        ),
    )


def json_contains(
    column: SQLColumnExpression[Any],
    fragment: object,
    *,
    dialect_name: str,
    path: Sequence[str] = (),
) -> ColumnElement[bool]:
    """构造跨方言 JSON 包含判定表达式。

    Args: column, fragment, dialect_name, path。
    """
    if dialect_name == "postgresql":
        target: Any = cast(column, pg_dialect.JSONB())
        for key in path:
            target = target[key]
        return typing_cast("ColumnElement[bool]", target.contains(fragment))
    encoded = json.dumps(fragment, ensure_ascii=False)
    if path:
        json_path = _mysql_json_path(path)
        return func.json_contains(column, encoded, json_path) == 1
    return func.json_contains(column, encoded) == 1


def json_equals(
    column: SQLColumnExpression[Any],
    value: object,
    *,
    dialect_name: str,
) -> ColumnElement[bool]:
    """构造跨方言 JSON 列精确相等判定表达式。

    Args: column, value, dialect_name。
    """
    if dialect_name == "postgresql":
        return column == value
    encoded = json.dumps(value, ensure_ascii=False)
    return column == cast(literal(encoded, String()), JSON)


class _TrimLeading(FunctionElement[str]):
    """表示标准 ANSI SQL 的前导字符裁剪表达式。"""

    type = String()
    inherit_cache = False

    def __init__(self, column: SQLColumnExpression[str], chars: str) -> None:
        """初始化裁剪目标列与前导字符字面量。

        Args: column, chars。
        """
        super().__init__(column)
        self.chars = chars


@compiles(_TrimLeading)
def _compile_trim_leading(
    element: _TrimLeading, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """将前导裁剪元素编译为跨方言标准 TRIM(LEADING ... FROM ...)。

    Args: element, compiler, kwargs。
    """
    del kwargs
    arg = compiler.process(element.clauses)
    escaped = element.chars.replace("'", "''")
    return f"TRIM(LEADING '{escaped}' FROM {arg})"


@compiles(_TrimLeading, "sqlite")
def _compile_trim_leading_sqlite(
    element: _TrimLeading, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """在 SQLite 方言下将前导裁剪编译为 ltrim 函数调用。

    Args: element, compiler, kwargs。
    """
    del kwargs
    arg = compiler.process(element.clauses)
    escaped = element.chars.replace("'", "''")
    return f"ltrim({arg}, '{escaped}')"


def trim_leading(
    column: SQLColumnExpression[str], chars: str
) -> ColumnElement[str]:
    """构造跨方言兼容的前导字符裁剪表达式。

    Args: column, chars。
    """
    return _TrimLeading(column, chars)


class _CastUtcDateTime(FunctionElement[datetime]):
    """表示将文本表达式显式转换为 UTC 时间戳的跨方言类型转换。"""

    type = utc_datetime()
    inherit_cache = True


@compiles(_CastUtcDateTime)
def _compile_cast_utc_datetime_default(
    element: _CastUtcDateTime, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """在 PostgreSQL 等默认方言下编译为带时区时间戳转换。

    Args: element, compiler, kwargs。
    """
    del kwargs
    arg = compiler.process(element.clauses)
    return f"CAST({arg} AS TIMESTAMP WITH TIME ZONE)"


@compiles(_CastUtcDateTime, "mysql")
@compiles(_CastUtcDateTime, "mariadb")
def _compile_cast_utc_datetime_mysql(
    element: _CastUtcDateTime, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """在 MySQL 方言下兼容 RFC3339 Z 后缀与空串后转换为微秒精度 DATETIME(6)。

    Args: element, compiler, kwargs。
    """
    del kwargs
    arg = compiler.process(element.clauses)
    return (
        f"CASE WHEN {arg} IS NULL OR {arg} = '' OR {arg} = 'null' THEN NULL "
        f"ELSE CAST(CASE WHEN RIGHT({arg}, 1) = 'Z' "
        f"THEN CONCAT(LEFT({arg}, CHAR_LENGTH({arg}) - 1), '+00:00') "
        f"ELSE {arg} END AS DATETIME(6)) END"
    )


def cast_utc_datetime(
    expr: SQLColumnExpression[str | None],
) -> ColumnElement[datetime]:
    """将 RFC3339 文本表达式安全转换为跨方言 UTC 时间戳。

    Args: expr。
    """
    return _CastUtcDateTime(expr)
