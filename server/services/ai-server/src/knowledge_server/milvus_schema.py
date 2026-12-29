"""定义知识库在 Milvus 中使用的按维度分表集合名称与索引规格。"""

from __future__ import annotations

from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    MilvusCollectionSpec,
    MilvusFieldSpec,
    MilvusIndexSpec,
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

KB_CHUNK_PREFIX = "dt_kb_chunk_embeddings_"  # 知识库分块向量集合前缀
KB_GENERATION_PREFIX = "dt_kb_generation_embeddings_"  # 代次向量集合前缀
KB_INGEST_PREFIX = "dt_kb_ingest_vectors_"  # 摄取暂存向量集合前缀

_HNSW_PARAMS: tuple[tuple[str, int | float | str], ...] = (  # HNSW 建图参数
    ("M", 16),
    ("efConstruction", 200),
)


def validate_kb_dimensions(dim: int) -> int:
    """校验知识库 Milvus 向量维度位于允许范围内并返回整数维数。

    Args: dim。
    """
    if isinstance(dim, bool):
        raise ValueError("知识库向量维度不能为布尔值")
    resolved = int(dim)
    if resolved < 1 or resolved > MILVUS_CAPABILITIES.max_dimensions:
        raise ValueError(
            f"知识库 Milvus 向量维度超出范围：{resolved}"
            f"（允许 1..{MILVUS_CAPABILITIES.max_dimensions}）"
        )
    return resolved


def kb_chunk_collection(dim: int) -> str:
    """返回指定维度的知识库分块向量集合名。Args: dim。"""
    return f"{KB_CHUNK_PREFIX}{validate_kb_dimensions(dim)}"


def kb_generation_collection(dim: int) -> str:
    """返回指定维度的知识库代次向量集合名。Args: dim。"""
    return f"{KB_GENERATION_PREFIX}{validate_kb_dimensions(dim)}"


def kb_ingest_collection(dim: int) -> str:
    """返回指定维度的知识库摄取暂存向量集合名。Args: dim。"""
    return f"{KB_INGEST_PREFIX}{validate_kb_dimensions(dim)}"


def kb_chunk_collection_spec(dim: int) -> MilvusCollectionSpec:
    """构建指定维度的知识库分块向量集合完整规格。Args: dim。"""
    validated = validate_kb_dimensions(dim)
    return MilvusCollectionSpec(
        name=kb_chunk_collection(validated),
        fields=(
            MilvusFieldSpec(
                "chunk_id", "VarChar", is_primary=True, max_length=36
            ),
            MilvusFieldSpec("base_id", "VarChar", max_length=36),
            MilvusFieldSpec("embedding_model", "VarChar", max_length=128),
            MilvusFieldSpec("updated_at_us", "Int64"),
            MilvusFieldSpec("embedding", "FloatVector", dim=validated),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding",
                "idx_kb_chunk_hnsw",
                "HNSW",
                "COSINE",
                _HNSW_PARAMS,
            ),
            MilvusIndexSpec("base_id", "idx_kb_chunk_base", "INVERTED"),
            MilvusIndexSpec(
                "embedding_model", "idx_kb_chunk_model", "INVERTED"
            ),
        ),
    )


def kb_generation_collection_spec(dim: int) -> MilvusCollectionSpec:
    """构建指定维度的知识库代次向量集合完整规格。Args: dim。"""
    validated = validate_kb_dimensions(dim)
    return MilvusCollectionSpec(
        name=kb_generation_collection(validated),
        fields=(
            MilvusFieldSpec(
                "entry_id", "VarChar", is_primary=True, max_length=73
            ),
            MilvusFieldSpec("generation_id", "VarChar", max_length=36),
            MilvusFieldSpec("chunk_id", "VarChar", max_length=36),
            MilvusFieldSpec("embedding", "FloatVector", dim=validated),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding",
                "idx_kb_gen_hnsw",
                "HNSW",
                "COSINE",
                _HNSW_PARAMS,
            ),
            MilvusIndexSpec("generation_id", "idx_kb_gen_id", "INVERTED"),
            MilvusIndexSpec("chunk_id", "idx_kb_gen_chunk", "INVERTED"),
        ),
    )


def kb_ingest_collection_spec(dim: int) -> MilvusCollectionSpec:
    """构建指定维度的知识库摄取暂存向量集合完整规格。Args: dim。"""
    validated = validate_kb_dimensions(dim)
    return MilvusCollectionSpec(
        name=kb_ingest_collection(validated),
        fields=(
            MilvusFieldSpec(
                "entry_id", "VarChar", is_primary=True, max_length=96
            ),
            MilvusFieldSpec("document_id", "VarChar", max_length=36),
            MilvusFieldSpec("attempt", "VarChar", max_length=36),
            MilvusFieldSpec("ordinal", "Int64"),
            MilvusFieldSpec("created_at_us", "Int64"),
            MilvusFieldSpec("embedding", "FloatVector", dim=validated),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding", "idx_kb_ingest_flat", "FLAT", "COSINE"
            ),
            MilvusIndexSpec("document_id", "idx_kb_ingest_doc", "INVERTED"),
            MilvusIndexSpec("attempt", "idx_kb_ingest_attempt", "INVERTED"),
        ),
    )


def parse_kb_collection_dim(collection_name: str, prefix: str) -> int | None:
    """解析符合前缀约定的集合名末尾正整数维度，不匹配时返回空值。

    Args: collection_name, prefix。
    """
    if not collection_name.startswith(prefix):
        return None
    suffix = collection_name.removeprefix(prefix)
    if not suffix.isdigit() or suffix.startswith("0"):
        return None
    dimension = int(suffix)
    if 1 <= dimension <= MILVUS_CAPABILITIES.max_dimensions:
        return dimension
    return None


async def discover_kb_collections(
    client: AsyncMilvusClient, prefix: str
) -> list[str]:
    """发现当前 Milvus 库中匹配指定前缀且后缀为合法维度的集合名列表。

    Args: client, prefix。
    """
    names = await client.list_collections()
    return sorted(
        name
        for name in names
        if parse_kb_collection_dim(name, prefix) is not None
    )
