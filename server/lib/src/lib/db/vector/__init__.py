"""导出向量数据库引擎扩展协议、内置适配器、Milvus 客户端与注册表入口。"""

from lib.db.vector.milvus import MILVUS_CAPABILITIES, MilvusAdapter
from lib.db.vector.milvus_client import AsyncMilvusClient
from lib.db.vector.milvus_protocol import (
    MilvusCollectionSpec,
    MilvusConsistencyLevel,
    MilvusDataType,
    MilvusError,
    MilvusErrorKind,
    MilvusFieldSpec,
    MilvusHttpTransportProtocol,
    MilvusIndexSpec,
    MilvusIndexType,
    MilvusMetricType,
    MilvusSearchHit,
    MilvusSearchOptions,
    ParsedMilvusDsn,
    classify_milvus_error,
    is_collection_not_found,
    is_data_error,
    milvus_eq_filter,
    milvus_in_filter,
    parse_milvus_dsn,
    quote_milvus_str,
    validate_milvus_ident,
)
from lib.db.vector.pgvector import PGVECTOR_CAPABILITIES, PgVectorAdapter
from lib.db.vector.protocol import (
    VectorCapabilities,
    VectorDialectAdapter,
    VectorEndpoint,
)
from lib.db.vector.registry import (
    UnsupportedVectorEngine,
    get_vector_adapter,
)

__all__ = [
    "MILVUS_CAPABILITIES",
    "PGVECTOR_CAPABILITIES",
    "AsyncMilvusClient",
    "MilvusAdapter",
    "MilvusCollectionSpec",
    "MilvusConsistencyLevel",
    "MilvusDataType",
    "MilvusError",
    "MilvusErrorKind",
    "MilvusFieldSpec",
    "MilvusHttpTransportProtocol",
    "MilvusIndexSpec",
    "MilvusIndexType",
    "MilvusMetricType",
    "MilvusSearchHit",
    "MilvusSearchOptions",
    "ParsedMilvusDsn",
    "PgVectorAdapter",
    "UnsupportedVectorEngine",
    "VectorCapabilities",
    "VectorDialectAdapter",
    "VectorEndpoint",
    "classify_milvus_error",
    "get_vector_adapter",
    "is_collection_not_found",
    "is_data_error",
    "milvus_eq_filter",
    "milvus_in_filter",
    "parse_milvus_dsn",
    "quote_milvus_str",
    "validate_milvus_ident",
]
