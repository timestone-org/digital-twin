"""提供台账的列表查询、创建、详情查询、更新与删除接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params
from platform_server.apps.dataset.catalog import DATASET_MANAGE, DATASET_VIEW
from platform_server.apps.dataset.deps import (
    WriteGate,
    get_container,
    get_manage_context,
    get_session,
    require,
)
from platform_server.apps.dataset.schemas import (
    TableCreateIn,
    TableOut,
    TableSummaryOut,
    TableUpdateIn,
)
from platform_server.apps.dataset.services import table_service
from platform_server.container import Container
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/dataset-tables", tags=["dataset-table"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
PageDep = Annotated[PageParams, Depends(page_params)]
ViewDep = Annotated[CallerContext, Depends(require(DATASET_VIEW))]
ManageAuthDep = Annotated[CallerContext, Depends(require(DATASET_MANAGE))]
ManageDep = Annotated[WriteGate, Depends(get_manage_context)]


@router.get(
    "", response_model=ApiResponse[Page[TableSummaryOut]], summary="台账列表"
)
async def list_tables(
    session: SessionDep,
    page: PageDep,
    _viewer: ViewDep,
    q: str | None = None,
) -> ApiResponse[Page[TableSummaryOut]]:
    """分页查询台账列表，支持按关键词筛选。

    Args: session, page, _viewer, q。
    """
    return ok(await table_service.list_tables(session, keyword=q, page=page))


@router.post(
    "",
    response_model=ApiResponse[TableOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建台账",
)
async def create_table(
    payload: TableCreateIn,
    session: SessionDep,
    container: ContainerDep,
    response: Response,
    write: ManageDep,
) -> ApiResponse[TableOut]:
    """创建一张新台账。

    Args: payload, session, container, response, write。
    """
    created = await write.run_once(
        endpoint="create_dataset_table",
        model=TableOut,
        action=lambda: table_service.create_table(
            session,
            payload=payload,
            latest_cache=container.dataset.latest_cache,
        ),
    )
    response.headers["Location"] = f"{API_PREFIX}/dataset-tables/{created.id}"
    return ok(created, message="台账已创建")


@router.get(
    "/{table_id}", response_model=ApiResponse[TableOut], summary="台账详情"
)
async def read_table(
    table_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[TableOut]:
    """查询指定台账的详情及其列定义。

    Args: table_id, session, _viewer。
    """
    return ok(await table_service.get_table(session, table_id))


@router.patch(
    "/{table_id}", response_model=ApiResponse[TableOut], summary="更新台账"
)
async def update_table(
    table_id: uuid.UUID,
    payload: TableUpdateIn,
    session: SessionDep,
    container: ContainerDep,
    _caller: ManageAuthDep,
) -> ApiResponse[TableOut]:
    """更新指定台账的基本信息。

    Args: table_id, payload, session, container, _caller。
    """
    updated = await table_service.update_table(
        session,
        table_id=table_id,
        payload=payload,
        dirty=container.dataset.dirty,
    )
    return ok(updated, message="台账已更新")


@router.delete(
    "/{table_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除台账",
)
async def delete_table(
    table_id: uuid.UUID,
    session: SessionDep,
    container: ContainerDep,
    _caller: ManageAuthDep,
    is_forced: Annotated[bool, Query(alias="force")] = False,
) -> Response:
    """删除指定台账，存在历史数据或公式引用时需强制删除。

    Args: table_id, session, container, _caller, is_forced。
    """
    await table_service.delete_table(
        session,
        table_id=table_id,
        is_forced=is_forced,
        dirty=container.dataset.dirty,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
