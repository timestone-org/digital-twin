"""导出向量数据库引擎扩展协议、内置适配器与注册表入口。"""

from lib.db.vector.pgvector import PGVECTOR_CAPABILITIES, PgVectorAdapter
from lib.db.vector.protocol import (
    VectorCapabilities,
    VectorDialectAdapter,
    VectorEndpoint,
)
from lib.db.vector.registry import (
    BUILTIN_VECTOR_ADAPTERS,
    DEFAULT_VECTOR_REGISTRY,
    UnsupportedVectorEngine,
    VectorRegistry,
    get_vector_adapter,
    resolve_vector_adapter,
    supported_vector_engines,
)

__all__ = [
    "BUILTIN_VECTOR_ADAPTERS",
    "DEFAULT_VECTOR_REGISTRY",
    "PGVECTOR_CAPABILITIES",
    "PgVectorAdapter",
    "UnsupportedVectorEngine",
    "VectorCapabilities",
    "VectorDialectAdapter",
    "VectorEndpoint",
    "VectorRegistry",
    "get_vector_adapter",
    "resolve_vector_adapter",
    "supported_vector_engines",
]
