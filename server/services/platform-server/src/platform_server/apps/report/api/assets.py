"""报告内嵌图片上传与只读读取端点。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.web import ApiResponse, ok
from platform_server.apps.report.catalog import REPORT_MANAGE, REPORT_VIEW
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.jobs import ReportAssetUploadOut
from platform_server.apps.report.services import asset_service
from platform_server.deps import get_object_store, require
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/report-assets", tags=["report-asset"])
StoreDep = Annotated[ObjectStore, Depends(get_object_store)]
ViewDep = Annotated[CallerContext, Depends(require(REPORT_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(REPORT_MANAGE))]


@router.post(":upload", response_model=ApiResponse[ReportAssetUploadOut])
async def upload_report_asset(
    request: Request,
    store: StoreDep,
    _caller: ManageDep,
) -> ApiResponse[ReportAssetUploadOut]:
    """接收原始图片二进制上传并存入对象存储。Args: request, store, _caller。"""
    payload = bytearray()
    async for chunk in request.stream():
        if len(payload) + len(chunk) > asset_service.MAX_IMAGE_BYTES:
            raise ReportInvalid("图片大小不能超过 5 MB")
        payload.extend(chunk)
    return ok(await asset_service.upload_image(store, bytes(payload)))


@router.get("/{asset_key}", response_class=Response)
async def read_report_asset(
    asset_key: str, store: StoreDep, _viewer: ViewDep
) -> Response:
    """只读返回已上传的报告图片字节。Args: asset_key, store, _viewer。"""
    found = await asset_service.load_image(store, asset_key)
    return Response(
        content=found.payload,
        media_type=found.content_type,
        headers={"Cache-Control": "private, max-age=3600"},
    )
