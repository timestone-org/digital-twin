"""提供知识库已发布嵌入空间的核验与状态判定能力。"""

import hashlib
from typing import Protocol, runtime_checkable

from knowledge_server.apps.knowledge.models import KnowledgeBase
from knowledge_server.apps.knowledge.models.knowledge_base import (
    EMBEDDING_MODEL_MAX_LENGTH,
)
from knowledge_server.apps.knowledge.schemas.reembedding import VectorStatus
from knowledge_server.apps.knowledge.services.embedding.ports import (
    Embedder,
    EmbeddingSpace,
    SnapshotEmbedder,
)

# 未记录嵌入来源的提示语
UNVERIFIED = "旧向量未记录可核验的嵌入来源，请管理员预览并启动整库重嵌"
MISMATCH = (  # 嵌入空间不匹配的提示语
    "当前可用模型与知识库固定的嵌入空间不同，请恢复原模型或由管理员整库重嵌"
)
NO_SPACE = "这个库还没有可核验的向量索引"  # 无向量索引提示语
NO_MODEL = "这套部署没接嵌入档"  # 未配置嵌入模型提示语
NOTES = {  # 向量状态对应说明映射
    "unindexed": NO_SPACE,
    "legacy_unverified": UNVERIFIED,
    "model_unavailable": NO_MODEL,
    "space_mismatch": MISMATCH,
    "ready": "",
}


def current(embedder: Embedder) -> EmbeddingSpace | None:
    """返回嵌入器当前提供的目标嵌入空间。Args: embedder。"""
    return embedder.space if isinstance(embedder, SnapshotEmbedder) else None


@runtime_checkable
class PinnedResolver(Protocol):
    """定义按嵌入空间身份解析嵌入器的协议。"""

    def for_space(self, identity: str) -> SnapshotEmbedder | None:
        """返回绑定至指定嵌入空间身份的嵌入器。

        Args: identity。
        """
        ...


def for_base(
    base: KnowledgeBase, embedder: Embedder
) -> SnapshotEmbedder | None:
    """获取匹配知识库已发布嵌入空间的嵌入器。Args: base, embedder。"""
    required = base.embedding_space_id
    if required is None:
        return None
    if (
        isinstance(embedder, SnapshotEmbedder)
        and embedder.space is not None
        and embedder.space.identity == required
    ):
        return embedder
    if isinstance(embedder, PinnedResolver):
        return embedder.for_space(required)
    return None


def status(base: KnowledgeBase, embedder: Embedder) -> VectorStatus:
    """判定知识库当前的向量索引可用状态。Args: base, embedder。"""
    if base.embedding_space_id is None:
        return (
            "legacy_unverified"
            if base.embedding_model is not None
            else "unindexed"
        )
    if for_base(base, embedder) is not None:
        return "ready"
    return (
        "space_mismatch"
        if current(embedder) is not None
        else "model_unavailable"
    )


def tag(identity: str) -> str:
    """生成嵌入空间身份对应的存储标记。Args: identity。"""
    return "space:" + identity


def model_label(model: str) -> str:
    """生成适合持久化存储的有界模型名表示。Args: model。"""
    if len(model) <= EMBEDDING_MODEL_MAX_LENGTH:
        return model
    return "sha256:" + hashlib.sha256(model.encode()).hexdigest()
