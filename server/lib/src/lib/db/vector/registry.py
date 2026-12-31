"""提供向量数据库引擎适配器的显式只读注册表与查询入口。"""

from __future__ import annotations

from lib.db._registry import AdapterRegistry
from lib.db.vector.milvus import MilvusAdapter
from lib.db.vector.pgvector import PgVectorAdapter
from lib.db.vector.protocol import VectorDialectAdapter


class UnsupportedVectorEngine(ValueError):
    """表示请求的向量数据库引擎未在注册表中登记。"""


# 内置向量引擎适配器元组
_BUILTIN_VECTOR_ADAPTERS: tuple[VectorDialectAdapter, ...] = (
    PgVectorAdapter(),
    MilvusAdapter(),
)
# 全局默认向量引擎注册表
_DEFAULT_VECTOR_REGISTRY: AdapterRegistry[VectorDialectAdapter] = (
    AdapterRegistry(
        _BUILTIN_VECTOR_ADAPTERS,
        kind_label="向量数据库引擎",
        error_type=UnsupportedVectorEngine,
    )
)


def get_vector_adapter(name: str) -> VectorDialectAdapter:
    """从默认注册表按名称获取向量数据库引擎适配器。

    Args: name。
    """
    return _DEFAULT_VECTOR_REGISTRY.get(name)
