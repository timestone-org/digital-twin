"""点位历史只读 HTTP 路由，提供原始归档分页查询、最新值与分桶聚合接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query

from lib.auth import CallerContext
from lib.web import (
    ApiResponse,
    CursorPage,
    CursorParams,
    cursor_params,
    ok,
)
from platform_server.apps.collect.catalog import COLLECT_VIEW
from platform_server.apps.collect.crud import HistorySource
from platform_server.apps.collect.deps import get_container, require
from platform_server.apps.collect.schemas import (
    AggregateIn,
    AggregateOut,
    HistoryPointOut,
)
from platform_server.apps.collect.schemas.history import MAX_NODE_KEYS
from platform_server.apps.collect.services import history_service
from platform_server.container import Container
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/point-histories", tags=["point-history"]
)

ContainerDep = Annotated[Container, Depends(get_container)]
CursorDep = Annotated[CursorParams, Depends(cursor_params)]
ViewDep = Annotated[CallerContext, Depends(require(COLLECT_VIEW))]


def get_history_source(container: ContainerDep) -> HistorySource:
    """获取归档数据的只读访问源。

    Args: container。
    """
    return container.history


HistoryDep = Annotated[HistorySource, Depends(get_history_source)]


@router.get(
    "",
    response_model=ApiResponse[CursorPage[HistoryPointOut]],
    summary="点位历史",
)
async def list_history(
    source: HistoryDep,
    page: CursorDep,
    _viewer: ViewDep,
    node_keys: Annotated[list[str], Query(max_length=MAX_NODE_KEYS)],
    range_start: str,
    range_end: str,
) -> ApiResponse[CursorPage[HistoryPointOut]]:
    """按点位与时间区间游标分页查询历史读数。

    Args: source, page, _viewer, node_keys, range_start, range_end。
    """
    query = history_service.build_query(
        node_keys=node_keys,
        range_start=history_service.parse_moment(range_start, "range_start"),
        range_end=history_service.parse_moment(range_end, "range_end"),
    )
    return ok(
        await history_service.read_history(source, query=query, page=page)
    )


@router.get(
    "/latest",
    response_model=ApiResponse[HistoryPointOut | None],
    summary="单个点位最近保留的原始归档",
)
async def get_latest_history(
    node_key: str, source: HistoryDep, _viewer: ViewDep
) -> ApiResponse[HistoryPointOut | None]:
    """返回单个点位最近采样时刻的归档记录。

    Args: node_key, source, _viewer。
    """
    return ok(await history_service.latest_record(source, node_key))


@router.post(
    ":aggregate",
    response_model=ApiResponse[AggregateOut],
    summary="历史分桶聚合",
)
async def aggregate_history(
    payload: AggregateIn,
    source: HistoryDep,
    container: ContainerDep,
    _viewer: ViewDep,
) -> ApiResponse[AggregateOut]:
    """按时间窗口分桶聚合点位历史读数。

    Args: payload, source, container, _viewer。
    """
    return ok(
        await history_service.aggregate_history(
            source,
            payload=payload,
            default_timezone=container.settings.collect_bucket_timezone,
        )
    )
