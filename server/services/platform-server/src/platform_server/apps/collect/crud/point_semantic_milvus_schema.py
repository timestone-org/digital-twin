"""重导出平台点位语义索引在 Milvus 2.5 中的集合名称与模式规格。"""

from platform_server.point_semantic_milvus_schema import (
    POINT_EMBEDDING_PREFIX,
    POINT_META_COLLECTION,
    POINT_META_DUMMY_VECTOR,
    point_embedding_collection,
    point_embedding_collection_spec,
    point_meta_collection_spec,
    validate_point_dimensions,
)

__all__ = [
    "POINT_EMBEDDING_PREFIX",
    "POINT_META_COLLECTION",
    "POINT_META_DUMMY_VECTOR",
    "point_embedding_collection",
    "point_embedding_collection_spec",
    "point_meta_collection_spec",
    "validate_point_dimensions",
]
