"""提供跨关系型数据库方言的可移植列类型与 DDL 表达式。"""

from __future__ import annotations

import json
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, Protocol
from typing import cast as typing_cast

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Index,
    String,
    Text,
    Uuid,
    cast,
)
from sqlalchemy.dialects import postgresql as pg_dialect
from sqlalchemy.engine import Dialect
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.schema import CreateIndex
from sqlalchemy.sql import ColumnElement
from sqlalchemy.sql.compiler import DDLCompiler, SQLCompiler
from sqlalchemy.sql.functions import FunctionElement
from sqlalchemy.sql.type_api import TypeEngine, UserDefinedType


class _ValueProcessor(Protocol):
    """描述符合 SQLAlchemy 编解码协议的列值转换函数签名。"""

    def __call__(self, value: Any) -> Any:
        """转换单个绑定入参或查询结果值。Args: value。"""
        ...


class MySqlUuid(UserDefinedType[uuid.UUID]):
    """在 MySQL 中以 ASCII 二进制排序的 36 字符定长串存储 UUID。"""

    cache_ok = True

    def get_col_spec(self, **kwargs: Any) -> str:
        """返回 MySQL 定长 ASCII 二进制字符列 DDL 定义。Args: kwargs。"""
        del kwargs
        return "CHAR(36) CHARACTER SET ascii COLLATE ascii_bin"

    def bind_processor(self, dialect: Dialect) -> _ValueProcessor:
        """构造将 UUID 或字符串规范化为 36 字符小写串的绑定处理器。

        Args: dialect。
        """
        del dialect

        def _process(value: Any) -> Any:
            """规范化入库 UUID 值为标准字符串。Args: value。"""
            if value is None:
                return None
            if isinstance(value, uuid.UUID):
                return str(value)
            return str(uuid.UUID(str(value)))

        return _process

    def result_processor(
        self, dialect: Dialect, coltype: Any
    ) -> _ValueProcessor:
        """构造将数据库字符串还原为 UUID 对象的结果处理器。

        Args: dialect, coltype。
        """
        del dialect, coltype

        def _process(value: Any) -> Any:
            """将数据库读取值解析为 UUID 对象。Args: value。"""
            if value is None or isinstance(value, uuid.UUID):
                return value
            return uuid.UUID(str(value))

        return _process


class MySqlUtcDateTime(UserDefinedType[datetime]):
    """在 MySQL 中以微秒精度 DATETIME(6) 强制按 UTC 读写时间戳。"""

    cache_ok = True

    def get_col_spec(self, **kwargs: Any) -> str:
        """返回 MySQL 微秒精度时间列 DDL 定义。Args: kwargs。"""
        del kwargs
        return "DATETIME(6)"

    def bind_processor(self, dialect: Dialect) -> _ValueProcessor:
        """构造将带时区时间归一化为 UTC 朴素时间的绑定处理器。

        Args: dialect。
        """
        del dialect

        def _process(value: Any) -> Any:
            """校验时区并转换为无时区 UTC 时间。Args: value。"""
            if value is None:
                return None
            if not isinstance(value, datetime) or value.tzinfo is None:
                raise ValueError("UTC 时间列禁止写入不带时区的 datetime")
            return value.astimezone(UTC).replace(tzinfo=None)

        return _process

    def result_processor(
        self, dialect: Dialect, coltype: Any
    ) -> _ValueProcessor:
        """构造将 MySQL 无时区时间恢复为 UTC 时区时间的结果处理器。

        Args: dialect, coltype。
        """
        del dialect, coltype

        def _process(value: Any) -> Any:
            """为读出的时间附加 UTC 时区信息。Args: value。"""
            if value is None:
                return None
            if isinstance(value, datetime):
                if value.tzinfo is None:
                    return value.replace(tzinfo=UTC)
                return value.astimezone(UTC)
            return value

        return _process


class MySqlJsonArray(UserDefinedType[Any]):
    """在 MySQL 中以 JSON 数组持久化一维列表或元组并还原元素类型。"""

    cache_ok = True

    def __init__(
        self, *, is_frozen: bool = False, is_uuid_items: bool = False
    ) -> None:
        """初始化 JSON 数组编解码选项。

        Args: is_frozen, is_uuid_items。
        """
        super().__init__()
        self._is_frozen = is_frozen
        self._is_uuid_items = is_uuid_items

    def get_col_spec(self, **kwargs: Any) -> str:
        """返回 MySQL JSON 列 DDL 定义。Args: kwargs。"""
        del kwargs
        return "JSON"

    def bind_expression(self, bindvalue: Any) -> Any:
        """将绑定的 JSON 文本参数转为原生 JSON 类型以保证等值语义。

        Args: bindvalue。
        """
        return cast(bindvalue, JSON)

    def bind_processor(self, dialect: Dialect) -> _ValueProcessor:
        """构造将序列元素序列化为 JSON 字符串的绑定处理器。

        Args: dialect。
        """
        del dialect

        def _process(value: Any) -> Any:
            """将序列转换为 JSON 数组文本。Args: value。"""
            if value is None:
                return None
            converted = [
                str(item) if isinstance(item, uuid.UUID) else item
                for item in value
            ]
            return json.dumps(converted)

        return _process

    def result_processor(
        self, dialect: Dialect, coltype: Any
    ) -> _ValueProcessor:
        """构造将 JSON 数组还原为列表或元组的结果处理器。

        Args: dialect, coltype。
        """
        del dialect, coltype

        def _process(value: Any) -> Any:
            """反序列化 JSON 数组并按配置还原元素类型。Args: value。"""
            if value is None:
                return None
            decoded: Any = (
                json.loads(value)
                if isinstance(value, str | bytes | bytearray)
                else value
            )
            items: list[Any] = (
                [
                    (
                        item
                        if isinstance(item, uuid.UUID)
                        else uuid.UUID(str(item))
                    )
                    for item in decoded
                ]
                if self._is_uuid_items
                else list(decoded)
            )
            return tuple(items) if self._is_frozen else items

        return _process


def portable_uuid() -> TypeEngine[uuid.UUID]:
    """返回在 PostgreSQL 用原生 UUID、MySQL 用 CHAR(36) 的可移植 UUID 类型。"""
    return (
        Uuid(as_uuid=True)
        .with_variant(MySqlUuid(), "mysql")
        .with_variant(MySqlUuid(), "mariadb")
    )


def utc_datetime() -> DateTime:
    """返回保持时区语义、在 MySQL 映射为 DATETIME(6) 的 UTC 时间列类型。"""
    return (
        DateTime(timezone=True)
        .with_variant(MySqlUtcDateTime(), "mysql")
        .with_variant(MySqlUtcDateTime(), "mariadb")
    )


def portable_json(*, is_none_as_null: bool = False) -> TypeEngine[Any]:
    """返回在 PostgreSQL 用 JSONB、其余方言用 JSON 的结构化列类型。

    Args: is_none_as_null。
    """
    return JSON(none_as_null=is_none_as_null).with_variant(
        pg_dialect.JSONB(none_as_null=is_none_as_null), "postgresql"
    )


def portable_key_string(max_length: int) -> TypeEngine[str]:
    """返回在 PostgreSQL 用 Text、MySQL 用有界 VARCHAR 的索引键列类型。

    Args: max_length。
    """
    return (
        Text()
        .with_variant(String(max_length), "mysql")
        .with_variant(String(max_length), "mariadb")
    )


def portable_array(
    item_type: TypeEngine[Any] | type[TypeEngine[Any]],
    *,
    is_frozen: bool = False,
    is_uuid_items: bool = False,
) -> TypeEngine[Any]:
    """返回在 PostgreSQL 用原生 ARRAY、MySQL 用 JSON 数组的可移植数组列类型。

    Args: item_type, is_frozen, is_uuid_items。
    """
    resolved = item_type() if isinstance(item_type, type) else item_type
    mysql_variant = MySqlJsonArray(
        is_frozen=is_frozen, is_uuid_items=is_uuid_items
    )
    return (
        pg_dialect.ARRAY(resolved, as_tuple=is_frozen)
        .with_variant(mysql_variant, "mysql")
        .with_variant(mysql_variant, "mariadb")
    )


class UtcNow(FunctionElement[datetime]):
    """表示跨关系型数据库方言的当前 UTC 服务端时间戳默认表达式。"""

    type = utc_datetime()
    inherit_cache = True


@compiles(UtcNow)
def _compile_utc_now_default(
    element: UtcNow, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """按默认方言将当前时间表达式编译为 now()。

    Args: element, compiler, kwargs。
    """
    del element, compiler, kwargs
    return "now()"


@compiles(UtcNow, "mysql")
@compiles(UtcNow, "mariadb")
def _compile_utc_now_mysql(
    element: UtcNow, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """在 MySQL 中将当前时间表达式编译为微秒精度的 CURRENT_TIMESTAMP(6)。

    Args: element, compiler, kwargs。
    """
    del element, compiler, kwargs
    return "CURRENT_TIMESTAMP(6)"


@compiles(UtcNow, "sqlite")
def _compile_utc_now_sqlite(
    element: UtcNow, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """在 SQLite 中将当前时间表达式编译为 CURRENT_TIMESTAMP。

    Args: element, compiler, kwargs。
    """
    del element, compiler, kwargs
    return "CURRENT_TIMESTAMP"


def utc_now() -> UtcNow:
    """返回适用于服务端默认值的可移植当前 UTC 时间表达式。"""
    return UtcNow()


class DialectSql(ColumnElement[bool]):
    """按编译目标方言渲染对应 SQL 片段的表达式载体。"""

    type = Boolean()
    inherit_cache = False

    def __init__(
        self,
        *,
        postgresql: str,
        mysql: str,
        default: str | None = None,
        extra: Mapping[str, str] | None = None,
    ) -> None:
        """初始化多方言 SQL 片段映射。

        Args: postgresql, mysql, default, extra。
        """
        self.postgresql = postgresql
        self.mysql = mysql
        self.default = default if default is not None else postgresql
        self.extra = dict(extra) if extra else {}


@compiles(DialectSql)
def _compile_dialect_sql(
    element: DialectSql, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """按当前编译器方言返回对应的原生 SQL 片段。

    Args: element, compiler, kwargs。
    """
    del kwargs
    name = compiler.dialect.name
    if name in element.extra:
        return element.extra[name]
    if name == "postgresql":
        return element.postgresql
    if name in {"mysql", "mariadb"}:
        return element.mysql
    return element.default


def json_object_default() -> DialectSql:
    """返回可移植的空 JSON 对象服务端默认表达式。"""
    return DialectSql(
        postgresql="'{}'::jsonb",
        mysql="(JSON_OBJECT())",
        default="'{}'",
    )


def json_array_default() -> DialectSql:
    """返回可移植的空 JSON 数组服务端默认表达式。"""
    return DialectSql(
        postgresql="'[]'::jsonb",
        mysql="(JSON_ARRAY())",
        default="'[]'",
    )


def text_array_default() -> DialectSql:
    """返回可移植的空文本数组服务端默认表达式。"""
    return DialectSql(
        postgresql="'{}'::text[]",
        mysql="(JSON_ARRAY())",
        default="'[]'",
    )


def clock_default() -> DialectSql:
    """返回可移植的实时墙钟服务端默认表达式。"""
    return DialectSql(
        postgresql="clock_timestamp()",
        mysql="CURRENT_TIMESTAMP(6)",
        default="CURRENT_TIMESTAMP",
    )


def text_default(literal: str) -> DialectSql:
    """返回兼容 MySQL 文本列默认值的可移植字符串默认表达式。

    Args: literal。
    """
    escaped = literal.replace("'", "''")
    return DialectSql(
        postgresql=f"'{escaped}'",
        mysql=f"('{escaped}')",
        default=f"'{escaped}'",
    )


class DialectIndex(Index):
    """在 PostgreSQL 保留原生索引、MySQL 编译为表达式索引的跨方言索引。"""

    def __init__(
        self,
        name: str,
        *expressions: Any,
        mysql_expressions: Sequence[str],
        **kwargs: Any,
    ) -> None:
        """初始化支持 MySQL 表达式索引替代的索引定义。

        Args: name, expressions, mysql_expressions, kwargs。
        """
        self.mysql_expressions = tuple(mysql_expressions)
        super().__init__(name, *expressions, **kwargs)


class DialectUniqueIndex(DialectIndex):
    """在 PostgreSQL 保留原生唯一索引、MySQL 编译为函数唯一索引的跨方言索引。"""

    def __init__(
        self,
        name: str,
        *expressions: Any,
        mysql_expressions: Sequence[str],
        **kwargs: Any,
    ) -> None:
        """初始化支持 MySQL 函数索引替代的唯一索引定义。

        Args: name, expressions, mysql_expressions, kwargs。
        """
        kwargs["unique"] = True
        super().__init__(
            name,
            *expressions,
            mysql_expressions=mysql_expressions,
            **kwargs,
        )


@compiles(CreateIndex, "mysql")
@compiles(CreateIndex, "mariadb")
def _compile_dialect_index_mysql(
    element: CreateIndex, compiler: DDLCompiler, **kwargs: Any
) -> str:
    """将携带 MySQL 索引表达式的跨方言索引编译为 MySQL 8.0+ DDL。

    Args: element, compiler, kwargs。
    """
    index = element.element
    if (
        isinstance(index, DialectIndex)
        and index.mysql_expressions
        and index.table is not None
        and index.name is not None
    ):
        preparer = compiler.preparer
        table_name = preparer.format_table(index.table, use_schema=True)
        index_name = preparer.quote(index.name)
        expr_sql = ", ".join(index.mysql_expressions)
        keyword = "UNIQUE INDEX" if index.unique else "INDEX"
        return f"CREATE {keyword} {index_name} ON {table_name} ({expr_sql})"
    return str(
        typing_cast("Any", compiler).visit_create_index(element, **kwargs)
    )
