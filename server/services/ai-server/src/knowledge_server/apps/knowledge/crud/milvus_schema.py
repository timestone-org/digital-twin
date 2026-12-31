"""重导出知识库在 Milvus 中使用的按维度分表集合名称与索引规格。"""

from knowledge_server.milvus_schema import (
    KB_CHUNK_PREFIX,
    KB_GENERATION_PREFIX,
    KB_INGEST_PREFIX,
    discover_kb_collections,
    kb_chunk_collection,
    kb_chunk_collection_spec,
    kb_generation_collection,
    kb_generation_collection_spec,
    kb_ingest_collection,
    kb_ingest_collection_spec,
    parse_kb_collection_dim,
    validate_kb_dimensions,
)

__all__ = [
    "KB_CHUNK_PREFIX",
    "KB_GENERATION_PREFIX",
    "KB_INGEST_PREFIX",
    "discover_kb_collections",
    "kb_chunk_collection",
    "kb_chunk_collection_spec",
    "kb_generation_collection",
    "kb_generation_collection_spec",
    "kb_ingest_collection",
    "kb_ingest_collection_spec",
    "parse_kb_collection_dim",
    "validate_kb_dimensions",
]
