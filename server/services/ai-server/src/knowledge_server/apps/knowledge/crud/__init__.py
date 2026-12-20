"""提供知识库领域的数据访问子模块导出，不管理事务提交。"""

from knowledge_server.apps.knowledge.crud import (
    chunk,
    document,
    figure,
    knowledge_base,
    source,
)

__all__ = ["chunk", "document", "figure", "knowledge_base", "source"]
