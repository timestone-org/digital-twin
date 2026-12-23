"""提供向量数据库引擎适配器的显式只读注册表与解析入口。"""

from __future__ import annotations

from collections.abc import Sequence
from types import MappingProxyType

from sqlalchemy.engine import make_url

from lib.db.vector.milvus import MilvusAdapter
from lib.db.vector.pgvector import PgVectorAdapter
from lib.db.vector.protocol import VectorDialectAdapter

BUILTIN_VECTOR_ADAPTERS: tuple[VectorDialectAdapter, ...] = (
    PgVectorAdapter(),
    MilvusAdapter(),
)  # 内置向量引擎适配器元组


class UnsupportedVectorEngine(ValueError):
    """表示请求的向量数据库引擎未在注册表中登记。"""


class VectorRegistry:
    """管理不可变的向量数据库引擎适配器映射与解析。"""

    def __init__(
        self,
        adapters: Sequence[VectorDialectAdapter] = BUILTIN_VECTOR_ADAPTERS,
    ) -> None:
        """按显式适配器序列构建向量引擎注册表。

        Args: adapters。
        """
        by_name: dict[str, VectorDialectAdapter] = {}
        by_backend: dict[str, VectorDialectAdapter] = {}
        for adapter in adapters:
            if adapter.name in by_name:
                raise ValueError(f"重复注册的向量数据库引擎：{adapter.name}")
            by_name[adapter.name] = adapter
            for backend in adapter.backend_names:
                by_backend[backend] = adapter
        self._by_name = MappingProxyType(by_name)
        self._by_backend = MappingProxyType(by_backend)

    def names(self) -> tuple[str, ...]:
        """返回已注册向量引擎的有序名称元组。"""
        return tuple(self._by_name.keys())

    def get(self, name: str) -> VectorDialectAdapter:
        """按引擎名称获取对应适配器实例。

        Args: name。
        """
        adapter = self._by_name.get(name.strip().lower())
        if adapter is None:
            known = ", ".join(sorted(self._by_name))
            raise UnsupportedVectorEngine(
                f"不支持的向量数据库引擎：{name}（已支持：{known}）"
            )
        return adapter

    def resolve(
        self,
        dsn: str,
        *,
        engine: str | VectorDialectAdapter | None = None,
    ) -> VectorDialectAdapter:
        """优先按显式引擎、否则按连接串后端解析适配器。

        Args: dsn, engine。
        """
        if isinstance(engine, VectorDialectAdapter):
            return engine
        if isinstance(engine, str):
            return self.get(engine)
        backend = make_url(dsn).get_backend_name().lower()
        adapter = self._by_backend.get(backend)
        if adapter is None:
            known = ", ".join(sorted(self._by_backend))
            raise UnsupportedVectorEngine(
                f"无法从连接串识别受支持的向量引擎：{backend}（已支持：{known}）"
            )
        return adapter

    def with_adapters(self, *extra: VectorDialectAdapter) -> VectorRegistry:
        """返回追加扩展引擎后的新不可变注册表实例。

        Args: extra。
        """
        return VectorRegistry((*self._by_name.values(), *extra))


DEFAULT_VECTOR_REGISTRY = VectorRegistry()  # 全局默认向量引擎注册表


def get_vector_adapter(name: str) -> VectorDialectAdapter:
    """从默认注册表按名称获取向量数据库引擎适配器。

    Args: name。
    """
    return DEFAULT_VECTOR_REGISTRY.get(name)


def resolve_vector_adapter(
    dsn: str, *, engine: str | VectorDialectAdapter | None = None
) -> VectorDialectAdapter:
    """从默认注册表按连接串或显式引擎名解析向量适配器。

    Args: dsn, engine。
    """
    return DEFAULT_VECTOR_REGISTRY.resolve(dsn, engine=engine)


def supported_vector_engines() -> tuple[str, ...]:
    """返回默认注册表中已启用的全部向量引擎名称。"""
    return DEFAULT_VECTOR_REGISTRY.names()
