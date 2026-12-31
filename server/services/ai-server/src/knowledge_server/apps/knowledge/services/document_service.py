"""提供知识库文档的上传签发、登记、查询、重试、删除与预览编排能力。"""

import asyncio
import hashlib
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud import content_lock
from knowledge_server.apps.knowledge.errors import (
    DocumentIngestInProgress,
    DocumentNotFound,
    DuplicateDocument,
    FigureBytesGone,
    HistoricalSourceDocument,
    ObjectStoreDown,
    RawBytesGone,
    RawItemAbsent,
    SourceNotFound,
    UnsupportedRawItem,
    UploadNotFound,
)
from knowledge_server.apps.knowledge.models import KnowledgeDocument
from knowledge_server.apps.knowledge.schemas import (
    DocumentOut,
    RegisterDocumentIn,
    UploadTicketIn,
    UploadTicketOut,
)
from knowledge_server.apps.knowledge.services import ingest_queue
from knowledge_server.apps.knowledge.services.media_types import (
    is_inline_safe,
    media_type_of,
)
from knowledge_server.apps.knowledge.services.parsing import (
    ExternalParserBackend,
    accepted_suffixes,
)
from knowledge_server.apps.knowledge.services.released import released
from knowledge_server.apps.knowledge.services.sources import (
    UPLOAD_KIND,
    document_key,
    document_prefix,
    preview_key,
    staging_key,
    suffix_of,
)
from knowledge_server.settings import MAX_RAW_BYTES
from lib.db import after_commit
from lib.logging import get_logger
from lib.objectstore import (
    ObjectNotFound,
    ObjectStore,
    ObjectStoreError,
    PresignedPost,
    UploadLimits,
)
from lib.stream import StreamGroup, StreamLike
from lib.utils.ids import uuid7
from lib.web import Page, PageParams

_logger = get_logger("knowledge.document")

DUPLICATE_CONTENT = "这份内容已经在这个库里了"  # 重复内容提示语
UPLOAD_TTL_S = 15 * 60  # 上传凭证有效时长（秒）
MIN_UPLOAD_BYTES = 1  # 上传文件最小字节数


def document_out(row: KnowledgeDocument) -> DocumentOut:
    """将文档记录转换为对外响应模型。

    Args: row。
    """
    return DocumentOut(
        id=row.id,
        base_id=row.base_id,
        source_id=row.source_id,
        title=row.title,
        media_type=row.media_type,
        byte_size=row.byte_size,
        status=row.status,
        failure_reason=row.failure_reason,
        chunk_count=row.chunk_count,
        has_raw=row.object_key != "",
        created_at=row.created_at,
        ready_at=row.ready_at,
    )


def document_page(
    rows: Sequence[KnowledgeDocument], params: PageParams, total: int
) -> Page[DocumentOut]:
    """将文档记录列表转换为分页响应模型。

    Args: rows, params, total。
    """
    return Page[DocumentOut](
        items=[document_out(one) for one in rows],
        page=params.page,
        size=params.size,
        total=total,
    )


def _checked_suffix(
    filename: str, external: tuple[ExternalParserBackend, ...]
) -> str:
    """校验并返回当前部署支持的文件后缀。

    Args: filename, external。
    """
    allowed = accepted_suffixes(external)
    suffix = suffix_of(filename)
    if suffix not in allowed:
        raise UnsupportedRawItem(
            f"认不出 {filename} 是什么格式。这套部署收：{'、'.join(allowed)}"
        )
    return suffix


async def presign_upload(
    store: ObjectStore,
    base_id: uuid.UUID,
    body: UploadTicketIn,
    external: tuple[ExternalParserBackend, ...],
) -> UploadTicketOut:
    """生成文档标识并签发直传上传凭证。

    Args: store, base_id, body, external。
    """
    suffix = _checked_suffix(body.filename, external)
    if body.size_bytes > MAX_RAW_BYTES:
        raise UnsupportedRawItem(
            f"这份文件 {body.size_bytes} 字节，超过上限 {MAX_RAW_BYTES}"
        )
    document_id = uuid7()
    key = staging_key(base_id, document_id, suffix)
    ticket = await _presign(store, key, body)
    return UploadTicketOut(
        document_id=document_id,
        url=ticket.url,
        fields=ticket.fields,
        object_key=ticket.key,
        expires_seconds=ticket.expires_seconds,
    )


async def _presign(
    store: ObjectStore, key: str, body: UploadTicketIn
) -> PresignedPost:
    """向对象存储请求直传上传凭证。

    Args: store, key, body。
    """
    try:
        return await store.presign_post(
            key,
            content_type=body.content_type or "application/octet-stream",
            limits=UploadLimits(
                min_bytes=MIN_UPLOAD_BYTES, max_bytes=MAX_RAW_BYTES
            ),
            ttl_s=UPLOAD_TTL_S,
        )
    except ObjectStoreError as error:
        raise ObjectStoreDown("对象存储暂时不可用，请稍后再试") from error


async def _hashed(store: ObjectStore, staging: str) -> tuple[str, int]:
    """读取暂存对象并计算其内容摘要与字节数。

    Args: store, staging。
    """
    try:
        content = await store.get_bytes(staging)
    except ObjectNotFound as error:
        raise UploadNotFound("没有找到这次直传的原件，请重新上传") from error
    except ObjectStoreError as error:
        raise ObjectStoreDown("对象存储暂时不可用，请稍后再试") from error
    digest = await asyncio.to_thread(_sha256_of, content)
    return (digest, len(content))


def _sha256_of(content: bytes) -> str:
    """计算字节内容的 SHA-256 摘要十六进制串。

    Args: content。
    """
    return hashlib.sha256(content).hexdigest()


async def _drop_staging(store: ObjectStore, staging: str) -> None:
    """尝试清理已不再需要的暂存对象。

    Args: store, staging。
    """
    try:
        await store.delete(staging)
    except ObjectStoreError as error:
        _logger.warning(
            "knowledge_staging_left",
            "暂存原件清理失败",
            key=staging,
            error_type=type(error).__name__,
        )


async def _admit(
    session: AsyncSession,
    store: ObjectStore,
    base_id: uuid.UUID,
    staging: str,
    final: str,
) -> tuple[str, int]:
    """校验内容重复性并将暂存对象移至正式存储位置。

    Args: session, store, base_id, staging, final。
    """
    await released(session)
    digest, size = await _hashed(store, staging)
    if await crud.document.has_content_hash(session, base_id, digest):
        await _drop_staging(store, staging)
        raise DuplicateDocument(DUPLICATE_CONTENT)
    await released(session)
    try:
        await store.copy(staging, final)
    except ObjectStoreError as error:
        raise ObjectStoreDown("对象存储暂时不可用，请稍后再试") from error
    await _drop_staging(store, staging)
    return (digest, size)


async def _upload_source(
    session: AsyncSession, base_id: uuid.UUID, document_id: uuid.UUID
) -> uuid.UUID:
    """查询知识库的上传来源并校验文档尚未登记。

    Args: session, base_id, document_id。
    """
    source = await crud.source.find_source_by_kind(
        session, base_id, UPLOAD_KIND
    )
    if source is None:
        raise SourceNotFound("这个库没有上传通道")
    if await crud.document.get_document(session, document_id) is not None:
        raise DuplicateDocument("这份文档已经登记过了")
    return source.id


async def register_upload(
    session: AsyncSession,
    store: ObjectStore,
    base_id: uuid.UUID,
    body: RegisterDocumentIn,
    external: tuple[ExternalParserBackend, ...],
) -> DocumentOut:
    """完成直传文档的校验、转存与入库登记。

    Args: session, store, base_id, body, external。
    """
    source_id = await _upload_source(session, base_id, body.document_id)
    suffix = _checked_suffix(body.filename, external)
    staging = staging_key(base_id, body.document_id, suffix)
    final = document_key(base_id, body.document_id, suffix)
    digest, size = await _admit(session, store, base_id, staging, final)
    try:
        row = await crud.document.insert_document(
            session,
            crud.document.DocumentWrite(
                document_id=body.document_id,
                base_id=base_id,
                source_id=source_id,
                external_ref=final,
                title=body.filename,
                media_type="",
                object_key=final,
                byte_size=size,
                content_hash=digest,
            ),
        )
    except IntegrityError as error:
        raise DuplicateDocument(DUPLICATE_CONTENT) from error
    return document_out(row)


def queue_ingest(
    session: AsyncSession,
    stream: StreamLike,
    group: StreamGroup,
    document: DocumentOut,
    generation: uuid.UUID | None = None,
) -> None:
    """在事务提交后投递文档摄取任务。

    Args: session, stream, group, document, generation。
    """

    async def dispatch() -> None:
        """投递当前文档的摄取任务消息。"""
        await ingest_queue.dispatch_ingest(
            stream,
            group,
            ingest_queue.new_message(
                document.id,
                document.base_id,
                generation,
            ),
        )

    after_commit(session, dispatch)


async def read_document(
    session: AsyncSession, document_id: uuid.UUID
) -> KnowledgeDocument:
    """按标识查询文档记录，不存在时抛出异常。

    Args: session, document_id。
    """
    row = await crud.document.get_document(session, document_id)
    if row is None:
        raise DocumentNotFound("文档不存在")
    return row


async def requeue_document(
    session: AsyncSession,
    stream: StreamLike,
    group: StreamGroup,
    document_id: uuid.UUID,
    is_generation_enabled: bool,
) -> DocumentOut:
    """将文档重置为待处理并重新投递摄取任务。

    Args: session, stream, group, document_id, is_generation_enabled。
    """
    await content_lock.document(session, document_id)
    row = await read_document(session, document_id)
    if row.source_revision_state == "historical":
        raise HistoricalSourceDocument("历史原文保留供引用，请重新解析当前版本")
    is_source_version = row.source_revision_state in ("current", "pending")
    if (
        not is_source_version
        and not is_generation_enabled
        and row.ingest_generation is not None
    ):
        raise DocumentIngestInProgress("摄取期次正在切换，请稍后再重新解析")
    generation = (
        uuid7()
        if is_generation_enabled or is_source_version
        else row.ingest_generation
    )
    changed = await crud.document.mark_requeued(
        session, row.id, generation, is_locked=True
    )
    if changed == 0:
        raise DocumentIngestInProgress("这份文档正在解析，请完成后再重新解析")
    made = document_out(row)
    target = (
        ingest_queue.source_version_group(group) if is_source_version else group
    )
    queue_ingest(session, stream, target, made, generation)
    return made


async def drop_document(
    session: AsyncSession, store: ObjectStore, document_id: uuid.UUID
) -> None:
    """删除文档记录并在事务提交后清理关联对象。

    Args: session, store, document_id。
    """
    await content_lock.document(session, document_id)
    row = await read_document(session, document_id)
    key = row.object_key
    derived = document_prefix(row.base_id, row.id)
    affected = await crud.document.delete_document(
        session,
        document_id,
        is_locked=True,
        base_id=row.base_id,
    )
    if affected == 0:
        raise DocumentNotFound("文档不存在")

    async def sweep() -> None:
        """删除文档原件及其派生对象。"""
        if key:
            await store.delete(key)
        await store.delete_prefix(derived)

    after_commit(session, sweep)


@dataclass(frozen=True)
class FigureBytes:
    """表示文档图片的内容字节与响应元数据。"""

    content: bytes
    media_type: str
    etag: str  # 内容摘要 ETag


async def read_figure(
    session: AsyncSession,
    store: ObjectStore,
    document_id: uuid.UUID,
    figure_id: uuid.UUID,
) -> FigureBytes:
    """按文档与图片标识读取图片字节与元数据。

    Args: session, store, document_id, figure_id。
    """
    row = await crud.figure.get_figure(session, document_id, figure_id)
    if row is None:
        raise DocumentNotFound("没有这张图")
    object_key = row.object_key
    media_type = row.media_type or "application/octet-stream"
    etag = row.content_hash
    await released(session)
    try:
        content = await store.get_bytes(object_key)
    except ObjectNotFound as error:
        raise FigureBytesGone("这张图的字节已不在对象存储里") from error
    except ObjectStoreError as error:
        raise ObjectStoreDown("对象存储暂时不可用，请稍后再试") from error
    return FigureBytes(
        content=content,
        media_type=media_type,
        etag=etag,
    )


@dataclass(frozen=True)
class RawBytes:
    """表示文档原件或预览件的内容字节与响应元数据。"""

    content: bytes
    media_type: str
    filename: str  # 下载文件名
    etag: str  # 内容摘要 ETag
    is_inline: bool  # 是否允许内联展示
    is_fallback: bool = False  # 是否为非派生预览内容


async def read_raw(
    session: AsyncSession, store: ObjectStore, document_id: uuid.UUID
) -> RawBytes:
    """经鉴权读取文档原件字节与响应元数据。

    Args: session, store, document_id。
    """
    row = await read_document(session, document_id)
    await released(session)
    return await _read_raw(store, row)


async def _read_raw(store: ObjectStore, row: KnowledgeDocument) -> RawBytes:
    """根据文档记录读取原件字节与响应元数据。

    Args: store, row。
    """
    if not row.object_key:
        raise RawItemAbsent("这份文档来自外部系统，没有可看的原件")
    media_type = media_type_of(suffix_of(row.object_key))
    try:
        content = await store.get_bytes(row.object_key)
    except ObjectNotFound as error:
        raise RawBytesGone("这份原件的字节已不在对象存储里") from error
    except ObjectStoreError as error:
        raise ObjectStoreDown("对象存储暂时不可用，请稍后再试") from error
    return RawBytes(
        content=content,
        media_type=media_type,
        filename=row.title,
        etag=row.content_hash,
        is_inline=is_inline_safe(media_type),
    )


async def read_preview(
    session: AsyncSession, store: ObjectStore, document_id: uuid.UUID
) -> RawBytes:
    """读取文档的页面预览内容（PDF 原件或 DOCX 派生预览）。

    Args: session, store, document_id。
    """
    row = await read_document(session, document_id)
    await released(session)
    suffix = suffix_of(row.object_key)
    if not row.object_key or suffix == ".pdf":
        return await _read_raw(store, row)
    if suffix != ".docx":
        raise UnsupportedRawItem("只有 PDF 和 DOCX 原件支持页面预览")
    try:
        content = await store.get_bytes(preview_key(row.base_id, row.id))
    except ObjectNotFound:
        return _fallback_preview(await _read_raw(store, row))
    except ObjectStoreError as error:
        raise ObjectStoreDown("对象存储暂时不可用，请稍后再试") from error
    if not content.startswith(b"%PDF-"):
        return _fallback_preview(await _read_raw(store, row))
    return RawBytes(
        content=content,
        media_type="application/pdf",
        filename=_preview_filename(row.title),
        etag=hashlib.sha256(content).hexdigest(),
        is_inline=True,
    )


def _fallback_preview(raw: RawBytes) -> RawBytes:
    """将原件响应标记为不可缓存的兼容预览。

    Args: raw。
    """
    return RawBytes(
        content=raw.content,
        media_type=raw.media_type,
        filename=raw.filename,
        etag=raw.etag,
        is_inline=raw.is_inline,
        is_fallback=True,
    )


def _preview_filename(filename: str) -> str:
    """将文件名后缀替换为 PDF 后缀。

    Args: filename。
    """
    head, dot, _tail = filename.rpartition(".")
    return f"{head if dot and head else filename}.pdf"
