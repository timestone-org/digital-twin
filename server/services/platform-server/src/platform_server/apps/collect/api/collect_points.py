"""采集点位 HTTP 路由，提供查询、维护、导入与写值下发接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params
from platform_server.apps.collect.catalog import COLLECT_VIEW
from platform_server.apps.collect.deps import (
    DeleteManageContext,
    ManageContext,
    WriteContext,
    get_delete_manage_context,
    get_manage_context,
    get_point_query_context,
    get_session,
    get_update_manage_context,
    get_write_value_context,
    require,
)
from platform_server.apps.collect.schemas import (
    PointBatchOut,
    PointCreateIn,
    PointDeleteIn,
    PointOut,
    PointSavedOut,
    PointUpdateIn,
    WriteIn,
    WriteOut,
)
from platform_server.apps.collect.schemas.point_import import (
    PointImportIn,
    PointImportOut,
)
from platform_server.apps.collect.schemas.point_query import PointStatus
from platform_server.apps.collect.services import (
    field_service,
    point_import,
    point_query,
    point_service,
)
from platform_server.apps.collect.services.point_query import (
    PointFilters,
    PointQueryContext,
)
from platform_server.apps.dataset.services import column_service
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/collect-points", tags=["collect-point"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
PageDep = Annotated[PageParams, Depends(page_params)]
ViewDep = Annotated[CallerContext, Depends(require(COLLECT_VIEW))]
ManageDep = Annotated[WriteContext, Depends(get_manage_context)]
UpdateManageDep = Annotated[ManageContext, Depends(get_update_manage_context)]
DeleteManageDep = Annotated[
    DeleteManageContext, Depends(get_delete_manage_context)
]
WriteValueDep = Annotated[WriteContext, Depends(get_write_value_context)]
QueryContextDep = Annotated[PointQueryContext, Depends(get_point_query_context)]

REASON_POINT_CHANGED = "point_changed"  # 点位变更通知原因


def list_filters(
    source_id: uuid.UUID | None = None,
    q: str | None = None,
    status: PointStatus = "all",
    code: Annotated[
        str | None, Query(description="按点位编码区分大小写精确匹配")
    ] = None,
) -> PointFilters:
    """组合点位列表查询条件。Args: source_id, q, status, code。"""
    return PointFilters(
        source_id=source_id, keyword=q, code=code, status=status
    )


FilterDep = Annotated[PointFilters, Depends(list_filters)]


@router.get("", response_model=ApiResponse[Page[PointOut]], summary="点位列表")
async def list_points(
    session: SessionDep,
    page: PageDep,
    _viewer: ViewDep,
    context: QueryContextDep,
    filters: FilterDep,
) -> ApiResponse[Page[PointOut]]:
    """按筛选条件分页列出点位。

    Args: session, page, _viewer, context, filters。
    """
    return ok(
        await point_query.list_points(
            session, context, filters=filters, page=page
        )
    )


@router.post(
    "",
    response_model=ApiResponse[PointBatchOut],
    status_code=status.HTTP_201_CREATED,
    summary="批量创建点位",
)
async def create_points(
    payload: PointCreateIn,
    session: SessionDep,
    response: Response,
    write: ManageDep,
) -> ApiResponse[PointBatchOut]:
    """批量创建点位并支持幂等键。

    Args: payload, session, response, write。
    """
    created = await write.run_once(
        endpoint="create_collect_points",
        model=PointBatchOut,
        action=lambda: point_service.create_points(
            session, bus=write.bus, payload=payload, actor=write.audit_actor
        ),
    )
    await write.plans.notify(reason=REASON_POINT_CHANGED)
    _set_location(response, created)
    return ok(created, message="点位已创建")


@router.post(
    ":import",
    response_model=ApiResponse[PointImportOut],
    summary="按编码批量导入并更新点位",
)
async def import_points(
    payload: PointImportIn, session: SessionDep, write: ManageDep
) -> ApiResponse[PointImportOut]:
    """按编码批量导入并更新点位。Args: payload, session, write。"""
    result = await write.run_once(
        endpoint="import_collect_points",
        model=PointImportOut,
        action=lambda: point_import.import_points(
            session, bus=write.bus, payload=payload, actor=write.audit_actor
        ),
    )
    await write.plans.notify(reason=REASON_POINT_CHANGED)
    return ok(result, message="点位已导入")


@router.patch(
    "/{point_id}",
    response_model=ApiResponse[PointSavedOut],
    summary="更新点位",
)
async def update_point(
    point_id: uuid.UUID,
    payload: PointUpdateIn,
    session: SessionDep,
    write: UpdateManageDep,
) -> ApiResponse[PointSavedOut]:
    """更新指定点位配置。

    Args: point_id, payload, session, write。
    """
    saved = await point_service.update_point(
        session,
        bus=write.bus,
        point_id=point_id,
        payload=payload,
        actor=write.audit_actor,
    )
    await write.plans.notify(reason=REASON_POINT_CHANGED)
    return ok(saved, message="点位已更新")


@router.delete(
    "/{point_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除点位",
)
async def delete_point(
    point_id: uuid.UUID,
    session: SessionDep,
    write: DeleteManageDep,
    is_forced: Annotated[bool, Query(alias="force")] = False,
) -> Response:
    """删除指定点位，可强制跳过引用检查。

    Args: point_id, session, write, is_forced。
    """
    await point_service.delete_point(
        session,
        point_id=point_id,
        ledger_references=column_service.count_point_references,
        is_forced=is_forced,
        actor=write.audit_actor,
        vector_session=write.vector_session,
        vector_client=write.vector_client,
    )
    await write.plans.notify(reason=REASON_POINT_CHANGED)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    ":batch-delete",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="批量删除点位",
)
async def batch_delete_points(
    payload: PointDeleteIn,
    session: SessionDep,
    write: DeleteManageDep,
) -> Response:
    """批量删除点位，可强制跳过引用检查。

    Args: payload, session, write。
    """
    await point_service.delete_points(
        session,
        point_ids=payload.point_ids,
        ledger_references=column_service.count_point_references,
        is_forced=payload.is_forced,
        actor=write.audit_actor,
        vector_session=write.vector_session,
        vector_client=write.vector_client,
    )
    await write.plans.notify(reason=REASON_POINT_CHANGED)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{point_id}:write",
    response_model=ApiResponse[WriteOut],
    summary="下发写值",
)
async def write_point(
    point_id: uuid.UUID,
    payload: WriteIn,
    session: SessionDep,
    write: WriteValueDep,
) -> ApiResponse[WriteOut]:
    """向现场下发写值，要求携带幂等键。

    Args: point_id, payload, session, write。
    """
    return ok(
        await _write_once(session, point_id, payload, write),
        message="写值已下发",
    )


async def _write_once(
    session: AsyncSession,
    point_id: uuid.UUID,
    payload: WriteIn,
    write: WriteContext,
) -> WriteOut:
    """在幂等控制下执行设备写值。Args: session, point_id, payload, write。"""
    return await write.run_once(
        endpoint=f"write_collect_point:{point_id}",
        model=WriteOut,
        action=lambda: field_service.write_point(
            session,
            bus=write.bus,
            point_id=point_id,
            value=payload.value,
            actor=write.audit_actor,
        ),
    )


def _set_location(response: Response, created: PointBatchOut) -> None:
    """仅创建单条点位时写入 Location 响应头。

    Args: response, created。
    """
    if len(created.items) == 1:
        first = created.items[0]
        response.headers["Location"] = f"{API_PREFIX}/collect-points/{first.id}"
