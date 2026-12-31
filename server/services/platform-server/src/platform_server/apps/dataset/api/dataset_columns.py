"""提供台账列的查询、创建、重排、更新与删除接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dataset.catalog import DATASET_MANAGE, DATASET_VIEW
from platform_server.apps.dataset.deps import (
    WriteGate,
    get_container,
    get_manage_context,
    get_session,
    require,
)
from platform_server.apps.dataset.schemas import (
    ColumnCreateIn,
    ColumnOut,
    ColumnReorderIn,
    ColumnUpdateIn,
)
from platform_server.apps.dataset.services import column_service
from platform_server.container import Container
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/dataset-tables", tags=["dataset-column"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
ViewDep = Annotated[CallerContext, Depends(require(DATASET_VIEW))]
ManageAuthDep = Annotated[CallerContext, Depends(require(DATASET_MANAGE))]
ManageDep = Annotated[WriteGate, Depends(get_manage_context)]


@router.get(
    "/{table_id}/columns",
    response_model=ApiResponse[list[ColumnOut]],
    summary="列列表",
)
async def list_columns(
    table_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[list[ColumnOut]]:
    """查询指定台账的全部列定义。

    Args: table_id, session, _viewer。
    """
    return ok(await column_service.list_columns(session, table_id=table_id))


@router.post(
    "/{table_id}/columns",
    response_model=ApiResponse[ColumnOut],
    status_code=status.HTTP_201_CREATED,
    summary="新增列",
)
async def create_column(
    table_id: uuid.UUID,
    payload: ColumnCreateIn,
    session: SessionDep,
    container: ContainerDep,
    response: Response,
    write: ManageDep,
) -> ApiResponse[ColumnOut]:
    """为指定台账新增一列。

    Args: table_id, payload, session, container, response, write。
    """
    created = await write.run_once(
        endpoint=f"create_dataset_column:{table_id}",
        model=ColumnOut,
        action=lambda: column_service.create_column(
            session,
            table_id=table_id,
            payload=payload,
            latest_cache=container.dataset.latest_cache,
        ),
    )
    _set_location(response, table_id, created.id)
    return ok(created, message="台账列已创建")


@router.post(
    "/{table_id}/columns:reorder",
    response_model=ApiResponse[list[ColumnOut]],
    summary="整体重排列",
)
async def reorder_columns(
    table_id: uuid.UUID,
    payload: ColumnReorderIn,
    session: SessionDep,
    _caller: ManageAuthDep,
) -> ApiResponse[list[ColumnOut]]:
    """按指定顺序重排台账列。

    Args: table_id, payload, session, _caller。
    """
    ordered = await column_service.reorder_columns(
        session, table_id=table_id, payload=payload
    )
    return ok(ordered, message="台账列已重排")


@router.patch(
    "/{table_id}/columns/{column_id}",
    response_model=ApiResponse[ColumnOut],
    summary="更新列",
)
async def update_column(
    table_id: uuid.UUID,
    column_id: uuid.UUID,
    payload: ColumnUpdateIn,
    session: SessionDep,
    container: ContainerDep,
    _caller: ManageAuthDep,
) -> ApiResponse[ColumnOut]:
    """更新指定台账列的定义。

    Args: table_id, column_id, payload, session, container, _caller。
    """
    updated = await column_service.update_column(
        session,
        table_id=table_id,
        column_id=column_id,
        payload=payload,
        latest_cache=container.dataset.latest_cache,
    )
    return ok(updated, message="台账列已更新")


@router.delete(
    "/{table_id}/columns/{column_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除列",
)
async def delete_column(
    table_id: uuid.UUID,
    column_id: uuid.UUID,
    session: SessionDep,
    container: ContainerDep,
    _caller: ManageAuthDep,
    is_forced: Annotated[bool, Query(alias="force")] = False,
) -> Response:
    """删除指定台账列。

    Args: table_id, column_id, session, container, _caller, is_forced。
    """
    await column_service.delete_column(
        session,
        table_id=table_id,
        column_id=column_id,
        is_forced=is_forced,
        dirty=container.dataset.dirty,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _set_location(
    response: Response, table_id: uuid.UUID, column_id: uuid.UUID
) -> None:
    """设置新建列响应的 Location 头。

    Args: response, table_id, column_id。
    """
    response.headers["Location"] = (
        f"{API_PREFIX}/dataset-tables/{table_id}/columns/{column_id}"
    )
