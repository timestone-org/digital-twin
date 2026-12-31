"""提供台账数据记录的分页查询、录入、更新与删除接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, CursorPage, CursorParams, cursor_params, ok
from platform_server.apps.dataset.catalog import DATASET_VIEW
from platform_server.apps.dataset.deps import (
    get_record_locator,
    get_record_writer,
    get_session,
    require,
)
from platform_server.apps.dataset.schemas import (
    RecordCreateIn,
    RecordDeleteOut,
    RecordOut,
    RecordUpdateIn,
    RecordWriteOut,
)
from platform_server.apps.dataset.services import (
    RecordLocator,
    RecordWriter,
    record_read,
    record_write,
)
from platform_server.apps.dataset.services.record_read import RecordFilters
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/dataset-tables", tags=["dataset-record"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
CursorDep = Annotated[CursorParams, Depends(cursor_params)]
ViewDep = Annotated[CallerContext, Depends(require(DATASET_VIEW))]
WriteDep = Annotated[RecordWriter, Depends(get_record_writer)]
LocatorDep = Annotated[RecordLocator, Depends(get_record_locator)]


def list_filters(
    since: Annotated[str | None, Query()] = None,
    until: Annotated[str | None, Query()] = None,
) -> RecordFilters:
    """解析并构造记录查询的时间过滤条件。

    Args: since, until。
    """
    return record_read.parse_filters(since=since, until=until)


FiltersDep = Annotated[RecordFilters, Depends(list_filters)]


@router.get(
    "/{table_id}/records",
    response_model=ApiResponse[CursorPage[RecordOut]],
    summary="数据行列表",
)
async def list_records(
    table_id: uuid.UUID,
    session: SessionDep,
    page: CursorDep,
    filters: FiltersDep,
    _viewer: ViewDep,
) -> ApiResponse[CursorPage[RecordOut]]:
    """按时间倒序游标分页查询台账数据记录。

    Args: table_id, session, page, filters, _viewer。
    """
    return ok(
        await record_read.list_records(
            session, table_id=table_id, filters=filters, page=page
        )
    )


@router.post(
    "/{table_id}/records",
    response_model=ApiResponse[RecordWriteOut],
    status_code=status.HTTP_201_CREATED,
    summary="录入一行",
)
async def create_record(
    table_id: uuid.UUID,
    payload: RecordCreateIn,
    session: SessionDep,
    response: Response,
    writer: WriteDep,
) -> ApiResponse[RecordWriteOut]:
    """录入一条台账数据记录。

    Args: table_id, payload, session, response, writer。
    """
    created = await record_write.create_record(
        session, writer, table_id=table_id, payload=payload
    )
    response.headers["Location"] = (
        f"{API_PREFIX}/dataset-tables/{table_id}"
        f"/records/{created.record.row_id}"
    )
    return ok(created, message="数据行已录入")


@router.patch(
    "/{table_id}/records/{row_id}",
    response_model=ApiResponse[RecordWriteOut],
    summary="编辑一行",
)
async def update_record(
    payload: RecordUpdateIn,
    session: SessionDep,
    locator: LocatorDep,
    writer: WriteDep,
) -> ApiResponse[RecordWriteOut]:
    """更新一条台账数据记录。

    Args: payload, session, locator, writer。
    """
    saved = await record_write.update_record(
        session, writer, locator=locator, payload=payload
    )
    return ok(saved, message="数据行已更新")


@router.delete(
    "/{table_id}/records/{row_id}",
    response_model=ApiResponse[RecordDeleteOut],
    summary="删除一行",
)
async def delete_record(
    session: SessionDep, locator: LocatorDep, writer: WriteDep
) -> ApiResponse[RecordDeleteOut]:
    """删除一条台账数据记录并返回受影响结果。

    Args: session, locator, writer。
    """
    removed = await record_write.delete_record(session, writer, locator=locator)
    return ok(removed, message="数据行已删除")
