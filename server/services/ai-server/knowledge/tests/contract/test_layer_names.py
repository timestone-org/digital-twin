"""验证数据库约束、模型枚举与检索通道名称保持一致。"""

from knowledge_server.apps.knowledge.models.document import STATUSES
from knowledge_server.apps.knowledge.models.knowledge_base import STRATEGIES
from knowledge_server.apps.knowledge.models.source import KINDS
from knowledge_server.apps.knowledge.services.indexing import (
    KEYWORD_INDEXES,
    MILVUS,
    PGVECTOR,
    TRGM,
    VECTOR_INDEXES,
)

MIGRATION_STRATEGIES = ("naive", "hybrid", "agentic")  # 迁移约束策略名
MIGRATION_KINDS = ("upload", "platform")  # 迁移约束来源类型
MIGRATION_STATUSES = (  # 迁移约束文档状态
    "pending",
    "parsing",
    "chunking",
    "embedding",
    "indexing",
    "ready",
    "failed",
)


def test_strategy_names_match_the_check_constraint() -> None:
    """验证检索策略名称与迁移约束一致。"""
    assert STRATEGIES == MIGRATION_STRATEGIES


def test_source_kinds_match_the_check_constraint() -> None:
    """验证文档来源类型与迁移约束一致。"""
    assert KINDS == MIGRATION_KINDS


def test_document_statuses_match_the_check_constraint() -> None:
    """验证文档状态名称与迁移约束一致。"""
    assert STATUSES == MIGRATION_STATUSES


def test_index_lane_names_are_distinct() -> None:
    """验证向量与关键词索引通道名称互不重复。"""
    names = (*VECTOR_INDEXES, *KEYWORD_INDEXES)
    assert len(set(names)) == len(names)


def test_the_only_lanes_are_the_two_hard_dependencies() -> None:
    """验证索引通道集合仅包含既定向量与关键词实现。"""
    assert VECTOR_INDEXES == (PGVECTOR, MILVUS)
    assert KEYWORD_INDEXES == (TRGM,)
