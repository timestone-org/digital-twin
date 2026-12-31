"""定义平台点位语义索引在 Milvus 2.5 中的集合名称与模式规格。"""

from __future__ import annotations

from lib.db import (
    MILVUS_CAPABILITIES,
    MilvusCollectionSpec,
    MilvusFieldSpec,
    MilvusIndexSpec,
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

POINT_META_COLLECTION = "dt_point_embedding_meta"  # 点位嵌入元数据集合名
POINT_EMBEDDING_PREFIX = "dt_point_embeddings_"  # 按维度分表的点位向量集合前缀
POINT_META_DUMMY_VECTOR: tuple[float, float] = (  # 元数据集合固定二维占位向量
    1.0,
    0.0,
)
_POINT_HNSW_PARAMS: tuple[tuple[str, int | float | str], ...] = (  # HNSW 参数
    ("M", 16),
    ("efConstruction", 200),
)


def validate_point_dimensions(dimensions: int) -> int:
    """校验点位向量维度位于 Milvus 引擎允许范围内。Args: dimensions。"""
    if isinstance(dimensions, bool):
        raise ValueError("Milvus 向量维度必须为正整数")
    resolved = int(dimensions)
    if resolved < 1 or resolved > MILVUS_CAPABILITIES.max_dimensions:
        raise ValueError(
            f"Milvus 向量维度超出范围：{resolved}（允许 1.."
            f"{MILVUS_CAPABILITIES.max_dimensions}）"
        )
    return resolved


def point_embedding_collection(dimensions: int) -> str:
    """按向量维度返回平台点位向量集合名称。Args: dimensions。"""
    dim = validate_point_dimensions(dimensions)
    return f"{POINT_EMBEDDING_PREFIX}{dim}"


def point_meta_collection_spec() -> MilvusCollectionSpec:
    """构建平台点位嵌入元数据集合规格。"""
    return MilvusCollectionSpec(
        name=POINT_META_COLLECTION,
        fields=(
            MilvusFieldSpec(
                "point_id", "VarChar", is_primary=True, max_length=36
            ),
            MilvusFieldSpec("source_id", "VarChar", max_length=36),
            MilvusFieldSpec("content_hash", "VarChar", max_length=64),
            MilvusFieldSpec("model_signature", "VarChar", max_length=128),
            MilvusFieldSpec("has_embedding", "Bool"),
            MilvusFieldSpec("dimensions", "Int64"),
            MilvusFieldSpec("updated_at_us", "Int64"),
            MilvusFieldSpec("dummy_vec", "FloatVector", dim=2),
        ),
        indexes=(
            MilvusIndexSpec("dummy_vec", "idx_point_meta_vec", "FLAT", "IP"),
            MilvusIndexSpec(
                "model_signature", "idx_point_meta_sig", "INVERTED"
            ),
            MilvusIndexSpec("source_id", "idx_point_meta_source", "INVERTED"),
            MilvusIndexSpec(
                "has_embedding", "idx_point_meta_has_emb", "INVERTED"
            ),
        ),
    )


def point_embedding_collection_spec(dimensions: int) -> MilvusCollectionSpec:
    """构建指定维度的平台点位向量集合规格。Args: dimensions。"""
    dim = validate_point_dimensions(dimensions)
    return MilvusCollectionSpec(
        name=f"{POINT_EMBEDDING_PREFIX}{dim}",
        fields=(
            MilvusFieldSpec(
                "point_id", "VarChar", is_primary=True, max_length=36
            ),
            MilvusFieldSpec("source_id", "VarChar", max_length=36),
            MilvusFieldSpec("model_signature", "VarChar", max_length=128),
            MilvusFieldSpec("content_hash", "VarChar", max_length=64),
            MilvusFieldSpec("embedding", "FloatVector", dim=dim),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding",
                "idx_point_emb_hnsw",
                "HNSW",
                "IP",
                _POINT_HNSW_PARAMS,
            ),
            MilvusIndexSpec("model_signature", "idx_point_emb_sig", "INVERTED"),
            MilvusIndexSpec("source_id", "idx_point_emb_source", "INVERTED"),
        ),
    )
