"""提供关系型数据库方言适配器的显式只读注册表与解析入口。"""

from __future__ import annotations

from lib.db._registry import AdapterRegistry
from lib.db.dialects.mysql import MySqlDialectAdapter
from lib.db.dialects.postgresql import PostgresDialectAdapter
from lib.db.dialects.protocol import RelationalDialectAdapter


class UnsupportedDialect(ValueError):
    """表示请求的数据库方言未在注册表中登记。"""


_BUILTIN_DIALECTS: tuple[RelationalDialectAdapter, ...] = (  # 内置方言元组
    PostgresDialectAdapter(),
    MySqlDialectAdapter(),
)
# 全局默认关系型方言注册表
_DEFAULT_DIALECT_REGISTRY: AdapterRegistry[RelationalDialectAdapter] = (
    AdapterRegistry(
        _BUILTIN_DIALECTS,
        kind_label="关系型数据库方言",
        error_type=UnsupportedDialect,
    )
)


def get_dialect(name: str) -> RelationalDialectAdapter:
    """从默认注册表按名称获取方言适配器。

    Args: name。
    """
    return _DEFAULT_DIALECT_REGISTRY.get(name)


def resolve_dialect(
    dsn: str, *, dialect: str | RelationalDialectAdapter | None = None
) -> RelationalDialectAdapter:
    """从默认注册表按连接串或显式指定解析方言适配器。

    Args: dsn, dialect。
    """
    return _DEFAULT_DIALECT_REGISTRY.resolve(dsn, explicit=dialect)
