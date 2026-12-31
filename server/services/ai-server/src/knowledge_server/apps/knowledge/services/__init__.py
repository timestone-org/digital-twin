"""知识库服务层公开导出入口，提供能力装配与跨功能读写编排（ADR-0029）。"""

from knowledge_server.apps.knowledge.errors import (
    KnowledgeBaseNotFound,
    RetrievalUnavailable,
)
from knowledge_server.apps.knowledge.schemas import HitOut, SearchIn, SearchOut
from knowledge_server.apps.knowledge.services import (
    chunk_service,
    library_service,
    search_service,
)
from knowledge_server.apps.knowledge.services.capability import (
    Installed,
    ModelLanes,
    capability_of,
)

# 跨功能模块公开导出清单
__all__ = [
    "HitOut",
    "Installed",
    "KnowledgeBaseNotFound",
    "ModelLanes",
    "RetrievalUnavailable",
    "SearchIn",
    "SearchOut",
    "capability_of",
    "chunk_service",
    "library_service",
    "search_service",
]
