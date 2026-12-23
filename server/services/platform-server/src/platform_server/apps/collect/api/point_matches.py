"""采集点位语义候选只读 HTTP 路由。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query

from lib.auth import CallerContext
from lib.db import AsyncMilvusClient
from lib.web import ApiResponse, ok
from platform_server.apps.collect.catalog import COLLECT_VIEW
from platform_server.apps.collect.schemas.point_search import PointMatchesOut
from platform_server.apps.collect.services.point_search import PointSearch
from platform_server.container import Container
from platform_server.deps import get_container, require
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/collect-point-matches", tags=["collect-point"]
)


def point_search(
    container: Annotated[Container, Depends(get_container)],
    semantic: Annotated[
        bool, Query(description="允许使用已部署的语义检索")
    ] = True,
) -> PointSearch:
    """创建点位搜索服务，支持关闭语义检索。Args: container, semantic。"""
    ai = container.ai if semantic else None
    vector_client: AsyncMilvusClient | None = getattr(
        container, "vector_milvus_client", None
    )
    if vector_client is not None:
        return PointSearch(container.database, ai, vector_client=vector_client)
    vector_database = container.resolved_vector_database
    if vector_database is container.database:
        return PointSearch(container.database, ai)
    return PointSearch(container.database, ai, vector_database=vector_database)


@router.get(
    "", response_model=ApiResponse[PointMatchesOut], summary="点位混合搜索"
)
async def list_matches(
    search: Annotated[PointSearch, Depends(point_search)],
    _viewer: Annotated[CallerContext, Depends(require(COLLECT_VIEW))],
    q: Annotated[str, Query(min_length=1, max_length=300, pattern=r".*\S.*")],
    source_id: uuid.UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 6,
) -> ApiResponse[PointMatchesOut]:
    """搜索可绑定点位并回显降级状态。

    Args: search, _viewer, q, source_id, limit。
    """
    return ok(await search.search(q.strip(), source_id, limit))
