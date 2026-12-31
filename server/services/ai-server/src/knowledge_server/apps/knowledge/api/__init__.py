"""导出知识库功能包的全部对外 HTTP 路由集合。"""

from knowledge_server.apps.knowledge.api import (
    bases,
    capabilities,
    chunks,
    documents,
    reembeddings,
    search,
    sources,
)

ROUTERS = (  # 知识库对外路由注册顺序
    capabilities.router,
    bases.router,
    reembeddings.router,
    sources.router,
    documents.router,
    search.router,
    chunks.router,
)

__all__ = ["ROUTERS"]
