"""Word 直传凭证与异步导入入口。"""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.web import ApiResponse, ok
from platform_server.apps.report.catalog import REPORT_MANAGE
from platform_server.apps.report.deps import ImportContext, import_context
from platform_server.apps.report.schemas.jobs import (
    ImportStartIn,
    ImportTicketIn,
    ImportTicketOut,
    RenderOut,
)
from platform_server.apps.report.services.import_service import (
    upload_ticket,
    validate_source,
)
from platform_server.apps.report.services.render_service import start_import
from platform_server.deps import get_object_store, get_session, require
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/report-templates", tags=["report-import"]
)
StoreDep = Annotated[ObjectStore, Depends(get_object_store)]
ManageCallerDep = Annotated[CallerContext, Depends(require(REPORT_MANAGE))]
ImportDep = Annotated[ImportContext, Depends(import_context)]
SessionDep = Annotated[AsyncSession, Depends(get_session)]


@router.post(":upload-ticket", response_model=ApiResponse[ImportTicketOut])
async def issue_ticket(
    payload: ImportTicketIn, store: StoreDep, caller: ManageCallerDep
) -> ApiResponse[ImportTicketOut]:
    """签发 Word 模板直传凭证。Args: payload, store, caller。"""
    return ok(await upload_ticket(store, str(caller.user_id), payload))


@router.post(":import", status_code=202, response_model=ApiResponse[RenderOut])
async def import_document(
    payload: ImportStartIn,
    session: SessionDep,
    context: ImportDep,
) -> ApiResponse[RenderOut]:
    """发起已上传 Word 文档的异步导入任务。Args: payload, session, context。"""
    await validate_source(
        context.store, context.render.actor, payload.object_key
    )
    return ok(await start_import(session, payload.object_key, context.render))
