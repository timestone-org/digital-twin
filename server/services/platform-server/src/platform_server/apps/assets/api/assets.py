"""素材面 HTTP 路由：提供类型目录、直传凭证、确认、重压、浏览、改名与删除。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.web import MAX_OFFSET, ApiResponse, ok
from platform_server.apps.assets.catalog import ASSET_MANAGE, ASSET_VIEW
from platform_server.apps.assets.deps import (
    CompressDispatcher,
    get_compress_dispatcher,
    get_object_store,
    get_session,
    require,
)
from platform_server.apps.assets.schemas import (
    AssetKindOut,
    AssetOut,
    AssetUpdateIn,
    FinalizeUploadIn,
    PresignUploadIn,
    UploadTicketOut,
)
from platform_server.apps.assets.services import (
    FinalizeRequest,
    UploadRequest,
    delete_asset,
    finalize_upload,
    kind_catalog,
    list_assets,
    needs_compression,
    presign_upload,
    read_asset,
    rename_asset,
    request_recompression,
)
from platform_server.apps.assets.services.compress_queue import new_message
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/assets", tags=["asset"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
StoreDep = Annotated[ObjectStore, Depends(get_object_store)]
ViewDep = Annotated[CallerContext, Depends(require(ASSET_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(ASSET_MANAGE))]
DispatchDep = Annotated[CompressDispatcher, Depends(get_compress_dispatcher)]

DEFAULT_PAGE_SIZE = 50  # 列表默认每页条数
MAX_PAGE_SIZE = 200  # 列表每页最大条数
MAX_KEYWORD_LEN = 128  # 名字关键词长度上限


@router.get(
    "/kinds",
    response_model=ApiResponse[list[AssetKindOut]],
    summary="素材类型目录",
)
async def list_kinds(_viewer: ViewDep) -> ApiResponse[list[AssetKindOut]]:
    """列出可上传的素材类型与各自的类型/大小闸。

    Args: _viewer。
    """
    return ok(kind_catalog())


@router.get("", response_model=ApiResponse[list[AssetOut]], summary="素材列表")
async def list_all(
    session: SessionDep,
    _viewer: ViewDep,
    kind: str | None = None,
    q: str | None = Query(None, max_length=MAX_KEYWORD_LEN),
    limit: int = Query(DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE),
    offset: int = Query(0, ge=0, le=MAX_OFFSET),
) -> ApiResponse[list[AssetOut]]:
    """按类型与名字关键词列素材，新的在前。

    Args: session, _viewer, kind, q, limit, offset。
    """
    return ok(
        await list_assets(
            session, kind=kind, keyword=q, limit=limit, offset=offset
        )
    )


@router.get(
    "/{asset_id}", response_model=ApiResponse[AssetOut], summary="素材详情"
)
async def get_one(
    session: SessionDep, _viewer: ViewDep, asset_id: uuid.UUID
) -> ApiResponse[AssetOut]:
    """取一个素材。

    Args: session, _viewer, asset_id。
    """
    return ok(await read_asset(session, asset_id))


@router.post(
    ":presign-upload",
    response_model=ApiResponse[UploadTicketOut],
    status_code=status.HTTP_201_CREATED,
    summary="申请直传凭证",
)
async def presign(
    store: StoreDep, actor: ManageDep, body: PresignUploadIn
) -> ApiResponse[UploadTicketOut]:
    """铸造素材标识并签发直传表单凭证，不落库记录。

    Args: store, actor, body。
    """
    del actor
    ticket = await presign_upload(
        store,
        UploadRequest(
            kind=body.kind,
            content_type=body.content_type,
            size_bytes=body.size_bytes,
        ),
    )
    return ok(ticket)


@router.post(
    "/{asset_id}:finalize",
    response_model=ApiResponse[AssetOut],
    summary="确认直传完成",
)
async def finalize(
    session: SessionDep,
    store: StoreDep,
    *,
    actor: ManageDep,
    dispatcher: DispatchDep,
    asset_id: uuid.UUID,
    body: FinalizeUploadIn,
) -> ApiResponse[AssetOut]:
    """确认直传完成并保存素材记录，模型类素材同时触发压缩排队。

    Args: session, store, actor, dispatcher, asset_id, body。
    """
    request = FinalizeRequest(name=body.name, actor=actor.username)
    saved = await finalize_upload(session, store, asset_id, request)
    if needs_compression(saved):
        dispatcher.after_commit(session, new_message(asset_id))
    return ok(saved)


@router.post(
    "/{asset_id}:recompress",
    response_model=ApiResponse[AssetOut],
    summary="重压压缩档",
)
async def recompress(
    session: SessionDep,
    actor: ManageDep,
    dispatcher: DispatchDep,
    asset_id: uuid.UUID,
) -> ApiResponse[AssetOut]:
    """将模型各压缩档重置为待压缩状态并重新入队。

    Args: session, actor, dispatcher, asset_id。
    """
    del actor
    saved = await request_recompression(session, asset_id)
    dispatcher.after_commit(session, new_message(asset_id))
    return ok(saved, message="已排进压缩队列")


@router.patch(
    "/{asset_id}",
    response_model=ApiResponse[AssetOut],
    summary="改素材名",
)
async def rename_one(
    session: SessionDep,
    actor: ManageDep,
    asset_id: uuid.UUID,
    body: AssetUpdateIn,
) -> ApiResponse[AssetOut]:
    """修改素材显示名称，不改变关联字节与对象键。

    Args: session, actor, asset_id, body。
    """
    del actor
    return ok(
        await rename_asset(session, asset_id, body.name),
        message="素材已改名",
    )


@router.delete(
    "/{asset_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除素材",
)
async def remove_one(
    session: SessionDep, store: StoreDep, actor: ManageDep, asset_id: uuid.UUID
) -> Response:
    """删除指定素材及其存储对象，不存在时同样返回 204。

    Args: session, store, actor, asset_id。
    """
    del actor
    await delete_asset(session, store, asset_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
