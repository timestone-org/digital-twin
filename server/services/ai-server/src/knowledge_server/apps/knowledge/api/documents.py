"""提供文档的直传凭证签发、登记、查询、删除与重新解析接口。"""

import uuid
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.schemas import (
    DocumentOut,
    RegisterDocumentIn,
    UploadTicketIn,
    UploadTicketOut,
    checked_status,
)
from knowledge_server.apps.knowledge.services import (
    document_service,
    library_service,
)
from knowledge_server.apps.knowledge.services.parsing.ooxml_guard import (
    is_safe_figure_media_type,
)
from knowledge_server.catalog import (
    KNOWLEDGE_USE,
    KNOWLEDGE_WRITE,
)
from knowledge_server.container import Container
from knowledge_server.deps import get_container, get_session, require
from knowledge_server.settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params

router = APIRouter(prefix=f"{API_PREFIX}/documents", tags=["document"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
UseDep = Annotated[CallerContext, Depends(require(KNOWLEDGE_USE))]
WriteDep = Annotated[CallerContext, Depends(require(KNOWLEDGE_WRITE))]

FIGURE_CACHE_S = 3600  # 图片私有缓存时长（秒）
DOCX_MEDIA_TYPE = (  # DOCX 媒体类型
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)
PREVIEW_RESPONSES: dict[int | str, dict[str, Any]] = {  # 预览响应元数据
    200: {
        "description": "PDF 原件或 DOCX 的 PDF 派生预览，派生物缺席时为原 DOCX",
        "content": {
            "application/pdf": {
                "schema": {"type": "string", "format": "binary"}
            },
            DOCX_MEDIA_TYPE: {"schema": {"type": "string", "format": "binary"}},
        },
    }
}
RAW_CACHE_S = 3600  # 原件私有缓存时长（秒）
RAW_GUARD_HEADERS = {  # 原件与图片安全响应头
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
}
PageDep = Annotated[PageParams, Depends(page_params)]


@router.post(
    ":upload-ticket",
    response_model=ApiResponse[UploadTicketOut],
    status_code=status.HTTP_201_CREATED,
    summary="申请直传凭证",
)
async def upload_ticket(
    session: SessionDep,
    container: ContainerDep,
    _actor: WriteDep,
    base_id: Annotated[uuid.UUID, Query()],
    body: UploadTicketIn,
) -> ApiResponse[UploadTicketOut]:
    """签发文档直传凭证并生成文档标识。

    Args: session, container, _actor, base_id, body。
    """
    parsers = await container.current_external_parsers()
    await library_service.read_base(session, base_id)
    return ok(
        await document_service.presign_upload(
            container.objectstore, base_id, body, parsers
        )
    )


@router.post(
    "",
    response_model=ApiResponse[DocumentOut],
    status_code=status.HTTP_201_CREATED,
    summary="确认直传完成",
)
async def register(
    session: SessionDep,
    container: ContainerDep,
    _actor: WriteDep,
    base_id: Annotated[uuid.UUID, Query()],
    body: RegisterDocumentIn,
) -> ApiResponse[DocumentOut]:
    """登记已直传完成的文档并提交摄取任务。

    Args: session, container, _actor, base_id, body。
    """
    parsers = await container.current_external_parsers()
    await library_service.read_base(session, base_id)
    made = await document_service.register_upload(
        session, container.objectstore, base_id, body, parsers
    )
    document_service.queue_ingest(
        session, container.stream, container.ingest_group(), made
    )
    return ok(made)


@router.get("", response_model=ApiResponse[Page[DocumentOut]])
async def list_all(
    session: SessionDep,
    _viewer: UseDep,
    params: PageDep,
    base_id: Annotated[uuid.UUID, Query()],
    status_filter: Annotated[str, Query(alias="status")] = "",
) -> ApiResponse[Page[DocumentOut]]:
    """分页查询指定知识库下的文档，支持按摄取状态筛选。

    Args: session, _viewer, params, base_id, status_filter。
    """
    rows, total = await crud.document.list_documents(
        session,
        base_id,
        checked_status(status_filter),
        (params.offset, params.size),
    )
    return ok(document_service.document_page(rows, params, total))


@router.get("/{document_id}", response_model=ApiResponse[DocumentOut])
async def get_one(
    session: SessionDep, _viewer: UseDep, document_id: uuid.UUID
) -> ApiResponse[DocumentOut]:
    """获取单份文档详情。

    Args: session, _viewer, document_id。
    """
    row = await document_service.read_document(session, document_id)
    return ok(document_service.document_out(row))


async def _requeued(
    session: SessionDep, container: ContainerDep, document_id: uuid.UUID
) -> DocumentOut:
    """将指定文档重新入队等待解析。

    Args: session, container, document_id。
    """
    return await document_service.requeue_document(
        session,
        container.stream,
        container.ingest_group(),
        document_id,
        container.settings.ingest_generation_write_enabled,
    )


@router.post(
    "/{document_id}:reparse",
    response_model=ApiResponse[DocumentOut],
    summary="重新解析",
)
async def reparse(
    session: SessionDep,
    container: ContainerDep,
    _actor: WriteDep,
    document_id: uuid.UUID,
) -> ApiResponse[DocumentOut]:
    """将文档退回待处理状态并重新排队解析。

    Args: session, container, _actor, document_id。
    """
    return ok(await _requeued(session, container, document_id))


@router.get(
    "/{document_id}/figures/{figure_id}",
    summary="取一张解析出来的图",
    response_class=Response,
)
async def read_figure(
    session: SessionDep,
    container: ContainerDep,
    _viewer: UseDep,
    document_id: uuid.UUID,
    figure_id: uuid.UUID,
) -> Response:
    """获取指定文档中解析出的图片字节内容。

    Args: session, container, _viewer, document_id, figure_id。
    """
    made = await document_service.read_figure(
        session, container.objectstore, document_id, figure_id
    )
    return _figure_response(made)


def _figure_response(made: document_service.FigureBytes) -> Response:
    """构造包含缓存策略与安全响应头的图片响应。

    Args: made。
    """
    headers = {
        "ETag": f'"{made.etag}"',
        "Cache-Control": f"private, max-age={FIGURE_CACHE_S}",
        **RAW_GUARD_HEADERS,
    }
    media_type = made.media_type
    if not is_safe_figure_media_type(media_type):
        media_type = "application/octet-stream"
        headers["Content-Disposition"] = "attachment"
    return Response(
        content=made.content,
        media_type=media_type,
        headers=headers,
    )


@router.get(
    "/{document_id}/preview",
    summary="取 PDF 或 DOCX 原件的页面预览",
    response_class=Response,
    responses=PREVIEW_RESPONSES,
)
async def read_preview(
    session: SessionDep,
    container: ContainerDep,
    _viewer: UseDep,
    document_id: uuid.UUID,
) -> Response:
    """返回 PDF 原件；DOCX 优先使用 PDF 派生物。

    Args: session, container, _viewer, document_id。
    """
    made = await document_service.read_preview(
        session, container.objectstore, document_id
    )
    cache_control = (
        "private, no-store"
        if made.is_fallback
        else f"private, max-age={RAW_CACHE_S}"
    )
    return _raw_response(made, cache_control=cache_control)


@router.get(
    "/{document_id}/raw",
    summary="取原件的字节",
    response_class=Response,
)
async def read_raw(
    session: SessionDep,
    container: ContainerDep,
    _viewer: UseDep,
    document_id: uuid.UUID,
) -> Response:
    """获取文档原件字节内容，供预览或下载使用。

    Args: session, container, _viewer, document_id。
    """
    made = await document_service.read_raw(
        session, container.objectstore, document_id
    )
    return _raw_response(made)


def _raw_response(
    made: document_service.RawBytes,
    *,
    cache_control: str = f"private, max-age={RAW_CACHE_S}",
) -> Response:
    """构造包含缓存策略、安全响应头与下载头信息的原件响应。

    Args: made, cache_control。
    """
    return Response(
        content=made.content,
        media_type=made.media_type,
        headers={
            "ETag": f'"{made.etag}"',
            "Cache-Control": cache_control,
            "Content-Disposition": _disposition(made),
            **RAW_GUARD_HEADERS,
        },
    )


def _disposition(made: document_service.RawBytes) -> str:
    """生成包含展示方式与 UTF-8 编码文件名的 Content-Disposition 响应头。

    Args: made。
    """
    how = "inline" if made.is_inline else "attachment"
    return f"{how}; filename*=UTF-8''{quote(made.filename, safe='')}"


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def drop(
    session: SessionDep,
    container: ContainerDep,
    _actor: WriteDep,
    document_id: uuid.UUID,
) -> None:
    """删除指定文档及其关联对象。

    Args: session, container, _actor, document_id。
    """
    await document_service.drop_document(
        session, container.objectstore, document_id
    )
