"""提供关系型数据库方言适配器的显式只读注册表与解析入口。"""

from __future__ import annotations

from collections.abc import Sequence
from types import MappingProxyType

from sqlalchemy.engine import make_url

from lib.db.dialects.mysql import MySqlDialectAdapter
from lib.db.dialects.postgresql import PostgresDialectAdapter
from lib.db.dialects.protocol import RelationalDialectAdapter

BUILTIN_DIALECTS: tuple[RelationalDialectAdapter, ...] = (  # 内置方言元组
    PostgresDialectAdapter(),
    MySqlDialectAdapter(),
)


class UnsupportedDialect(ValueError):
    """表示请求的数据库方言未在注册表中登记。"""


class DialectRegistry:
    """管理不可变的关系型数据库方言适配器映射与解析。"""

    def __init__(
        self,
        adapters: Sequence[RelationalDialectAdapter] = BUILTIN_DIALECTS,
    ) -> None:
        """按显式适配器序列构建方言注册表。

        Args: adapters。
        """
        by_name: dict[str, RelationalDialectAdapter] = {}
        by_backend: dict[str, RelationalDialectAdapter] = {}
        for adapter in adapters:
            if adapter.name in by_name:
                raise ValueError(f"重复注册的数据库方言：{adapter.name}")
            by_name[adapter.name] = adapter
            for backend in adapter.backend_names:
                by_backend[backend] = adapter
        self._by_name = MappingProxyType(by_name)
        self._by_backend = MappingProxyType(by_backend)

    def names(self) -> tuple[str, ...]:
        """返回已注册方言的有序名称元组。"""
        return tuple(self._by_name.keys())

    def get(self, name: str) -> RelationalDialectAdapter:
        """按方言名称获取对应适配器实例。

        Args: name。
        """
        adapter = self._by_name.get(name.strip().lower())
        if adapter is None:
            known = ", ".join(sorted(self._by_name))
            raise UnsupportedDialect(
                f"不支持的关系型数据库方言：{name}（已支持：{known}）"
            )
        return adapter

    def resolve(
        self,
        dsn: str,
        *,
        dialect: str | RelationalDialectAdapter | None = None,
    ) -> RelationalDialectAdapter:
        """优先按显式方言、否则按连接串后端解析适配器。

        Args: dsn, dialect。
        """
        if isinstance(dialect, RelationalDialectAdapter):
            return dialect
        if isinstance(dialect, str):
            return self.get(dialect)
        backend = make_url(dsn).get_backend_name().lower()
        adapter = self._by_backend.get(backend)
        if adapter is None:
            known = ", ".join(sorted(self._by_backend))
            raise UnsupportedDialect(
                f"无法从连接串识别受支持的方言：{backend}（已支持：{known}）"
            )
        return adapter

    def with_adapters(
        self, *extra: RelationalDialectAdapter
    ) -> DialectRegistry:
        """返回追加扩展方言后的新不可变注册表实例。

        Args: extra。
        """
        return DialectRegistry((*self._by_name.values(), *extra))


DEFAULT_DIALECT_REGISTRY = DialectRegistry()  # 全局默认只读方言注册表


def get_dialect(name: str) -> RelationalDialectAdapter:
    """从默认注册表按名称获取方言适配器。

    Args: name。
    """
    return DEFAULT_DIALECT_REGISTRY.get(name)


def resolve_dialect(
    dsn: str, *, dialect: str | RelationalDialectAdapter | None = None
) -> RelationalDialectAdapter:
    """从默认注册表按连接串或显式指定解析方言适配器。

    Args: dsn, dialect。
    """
    return DEFAULT_DIALECT_REGISTRY.resolve(dsn, dialect=dialect)


def supported_dialects() -> tuple[str, ...]:
    """返回默认注册表中已启用的全部方言名称。"""
    return DEFAULT_DIALECT_REGISTRY.names()
