"""导出知识库嵌入服务的公共接口与构建函数。"""

from knowledge_server.apps.knowledge.services.embedding.ports import (
    Embedder,
    EmbeddingSpace,
    EmbeddingUnavailable,
    NullEmbedder,
    SnapshotEmbedder,
)
from knowledge_server.apps.knowledge.services.embedding.registry import (
    RemoteEmbedder,
    build_dynamic_embedder,
    build_embedder,
)

__all__ = [
    "Embedder",
    "EmbeddingSpace",
    "EmbeddingUnavailable",
    "NullEmbedder",
    "RemoteEmbedder",
    "SnapshotEmbedder",
    "build_dynamic_embedder",
    "build_embedder",
]
