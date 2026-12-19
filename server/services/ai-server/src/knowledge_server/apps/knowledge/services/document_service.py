"""文档的读写编排：签直传凭证、登记、列、删、重新解析。

⚠ 直传那两步刻意分开（签凭证 / 登记）。签凭证那一步**不落行**：没传成的
文档不会在库里留下半条记录，界面上也就不会出现一份永远停在 pending 的鬼影。

⚠ 登记之后才投队列，且**必须在事务提交之后**投：提交前投出去的话，worker
可能先于提交读到——那时文档行还不存在，它只能当成「文档已删」丢掉，
而原件其实好好的。
"""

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

DUPLICATE_CONTENT = "这份内容已经在这个库里了"
# 直传凭证的存活时长。⚠ 短一点：这张表单能往我们的桶里写字节，签出去之后
# 谁拿到都能用
UPLOAD_TTL_S = 15 * 60
# 允许的最小字节数。⚠ 不是 0：一份 0 字节的文件传得上去、解出来是空的、
# 状态却是 ready，而那与「这份文档里确实没这句话」长得一模一样
MIN_UPLOAD_BYTES = 1


def document_out(row: KnowledgeDocument) -> DocumentOut:
    """一行文档摊成出参。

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
    """一页文档摊成分页出参。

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
    """取一个这套部署认得的后缀；认不出就当场拒。

    ⚠ 在**签凭证那一步**就拒，不等到摄取时：让用户传完 200 MB 再告诉他
    「不收这种格式」是两次浪费，而第二次那句错还夹在异步管线里。

    ⚠ `external` 必须真的传进来：漏了的话名单里只有本地那几路，于是接了
    MinerU 之后传 PDF 仍会在这一步被拒——而能力面那边说的是「收 .pdf」。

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
    """铸一个文档 id 并签一张直传表单。**不落行**。

    ⚠ id 在这一步就铸好并编进对象键：登记那一步只认这个键，客户端没法把字节
    传到一个 id 下、再拿另一个 id 来登记。

    Args: store, base_id, body, external（接了哪几路外部解析后端）。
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
    """读一遍暂存的字节，回内容哈希与字节数。

    ⚠ 哈希在**服务端**算，不信客户端报的：客户端报什么我们就存什么的话，
    去重就成了一句空话——两份不同内容报同一个哈希，第二份会被当成重复丢掉。

    ⚠ 哈希放进线程里算：几十兆的原件在事件循环上算一遍要上百毫秒，期间连探针
    都答不了。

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
    """一段字节的 SHA-256 十六进制串。

    Args: content。
    """
    return hashlib.sha256(content).hexdigest()


async def _drop_staging(store: ObjectStore, staging: str) -> None:
    """尽力删暂存件。

    ⚠ 删失败只留下一份没人引用的字节，不影响正确性，
    所以不因此让整次登记失败。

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
    """判重，不重复才把暂存件挪进正式键；回内容哈希与字节数。

    ⚠ 判重在挪件**之前**：撞唯一键时事务已失败，无从核对正式键归不归自己，
    而同一文档 id 的并发登记里它就是胜出方的原件，不能在那时删。

    ⚠ 读原件与挪件之前都先了结只读事务：两者都是跨网络的外部 IO，而走到这里
    之前只查过库、一行都没写过。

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
    """这个库的上传通道；这个文档 id 已经登记过就当场拒。

    ⚠ 第一次登记已把暂存件挪走，不先拒的话再登记一次只会撞「原件不在」。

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
    """确认直传完成：算哈希、挪进正式键、落一行文档。

    ⚠ 这一步**不投队列**：投递要等事务提交之后。调用方拿到出参之后调
    `queue_ingest`。

    Args: session, store, base_id, body, external。
    """
    source_id = await _upload_source(session, base_id, body.document_id)
    suffix = _checked_suffix(body.filename, external)
    staging = staging_key(base_id, body.document_id, suffix)
    final = document_key(base_id, body.document_id, suffix)
    digest, size = await _admit(session, store, base_id, staging, final)
    try:
        await crud.document.insert_document(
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
        # ⚠ 翻成一句人话再抛。不翻的话冒上去的是一条 500，而那句里写着
        # 「duplicate key value violates unique constraint」——用户看不懂，
        # 而它其实是一件完全正常的事：这份内容已经在库里了
        raise DuplicateDocument(DUPLICATE_CONTENT) from error
    row = await crud.document.get_document(session, body.document_id)
    # pragma 理由：刚 flush 进去的行，取不到即数据库出了别的问题
    if row is None:  # pragma: no cover
        raise DocumentNotFound("文档刚登记就取不到了")
    return document_out(row)


def queue_ingest(
    session: AsyncSession,
    stream: StreamLike,
    group: StreamGroup,
    document: DocumentOut,
    generation: uuid.UUID | None = None,
) -> None:
    """事务提交之后把摄取任务投进队列。

    ⚠ 挂在 after-commit 钩子上而不是当场投：当场投的话，worker 可能先于提交
    读到，那时文档行还不存在。

    ⚠ `stream` 与 `group` 分成两个形参而不是打成一包：打包那一版把
    `StreamGroup` 当成了包本身，于是 `target.stream` 取到的是**流的名字**
    （一个字符串）而不是客户端——而它只在投递时炸，被那条「投递失败不回滚」
    的兜底吞成一行日志。真库用例才逮到。

    Args: session, stream, group, document, generation。
    """

    async def dispatch() -> None:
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
    """取一份文档；没有就抛。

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
    """把一份文档退回待处理并重新排队。

    ⚠ 这是这条链路上**唯一**的重试入口，而且它由人按（runtime-resilience §4：
    一条链路只有一层负责重试）。一份解不动的文档自动重试一万次也解不动，
    只会把 worker 占满。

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
        # ⚠ 第二次滚动时旧配置副本不能复投新期次；否则会造两个同 generation
        # 的 entry，而 entry 级 owner 保护不了同一文档的两条消息。
        raise DocumentIngestInProgress("摄取期次正在切换，请稍后再重新解析")
    generation = (
        uuid7()
        if is_generation_enabled or is_source_version
        else row.ingest_generation
    )
    changed = await crud.document.mark_requeued(session, row.id, generation)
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
    """删一份文档：先删行，提交之后再清对象。

    ⚠ 顺序不能反。先清对象再删行的话，删行失败会留下一行指着不存在的原件，
    而它看起来是一份正常文档，重新解析时才炸。

    ⚠ 清对象挂在提交之后：事务里禁做外部 IO。清失败只留下一份没人引用的
    字节，不影响正确性。

    Args: session, store, document_id。
    """
    row = await read_document(session, document_id)
    key = row.object_key
    derived = document_prefix(row.base_id, row.id)
    await crud.document.delete_document(session, document_id)

    async def sweep() -> None:
        if key:
            await store.delete(key)
        await store.delete_prefix(derived)

    after_commit(session, sweep)


@dataclass(frozen=True)
class FigureBytes:
    """一张图连它的字节，交给端点直接吐出去。"""

    content: bytes
    media_type: str
    # 内容哈希，当 ETag 用。⚠ 用它而不是 `updated_at`：同一张图重新解析之后
    # 哈希不变，浏览器那份缓存因此仍然有效
    etag: str


async def read_figure(
    session: AsyncSession,
    store: ObjectStore,
    document_id: uuid.UUID,
    figure_id: uuid.UUID,
) -> FigureBytes:
    """取一张图的字节。

    ⚠ **流字节而不是发预签名 URL。** 预签名 URL 一旦生成就是一条「谁拿到谁能
    看」的链接，而边缘那条 `/oss/` 是免认证 location；流字节则每一次都经
    `auth_request` 判过权限。图一般几十 KB，过一趟服务的代价可以接受。

    ⚠ 按 `(document_id, figure_id)` 一起取：只按图 id 取的话，换一个文档 id
    就能把别的库的图取出来——而那两个 id 单看都是合法的 uuid。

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
        # ⚠ 与「没这一行」分开报：行还在而字节没了意味着桶被清过，
        # 而那是运维要知道的事，不是「用户点了个不存在的图」
        raise FigureBytesGone("这张图的字节已不在对象存储里") from error
    return FigureBytes(
        content=content,
        media_type=media_type,
        etag=etag,
    )


@dataclass(frozen=True)
class RawBytes:
    """一份原件连它的字节，交给端点直接吐出去。"""

    content: bytes
    media_type: str
    # 下载时显示的名字，即文档行上那个原始文件名
    filename: str
    # 内容哈希，当 ETag 用
    etag: str
    # 能不能让浏览器当场摊开。⚠ 为假时端点回 `attachment`
    is_inline: bool
    # 预览端点拿不到派生 PDF 时为真；响应必须禁缓存，稍后重开才能切到 PDF
    is_fallback: bool = False


async def read_raw(
    session: AsyncSession, store: ObjectStore, document_id: uuid.UUID
) -> RawBytes:
    """经鉴权返回原件字节，供预览与下载。

    对象键后缀决定媒体类型，直传凭证的 `MAX_RAW_BYTES` 限制内存占用。

    Args: session, store, document_id。
    """
    row = await read_document(session, document_id)
    await released(session)
    return await _read_raw(store, row)


async def _read_raw(store: ObjectStore, row: KnowledgeDocument) -> RawBytes:
    """读取已登记原件的字节及响应元数据。

    Args: store, row。
    """
    if not row.object_key:
        # ⚠ 与「没这份文档」分开报：外部系统那一路的一行压根没有过原件，
        # 而它明明就在那张表里列着
        raise RawItemAbsent("这份文档来自外部系统，没有可看的原件")
    media_type = media_type_of(suffix_of(row.object_key))
    try:
        content = await store.get_bytes(row.object_key)
    except ObjectNotFound as error:
        # ⚠ 与「没有原件」分开报：行还在而字节没了意味着桶被清过，
        # 那是运维要知道的事
        raise RawBytesGone("这份原件的字节已不在对象存储里") from error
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
    """读取 PDF 原件，或优先取 DOCX 的 PDF 派生物。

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
    """原件标成不可缓存的兼容预览。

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
    """原文件名换成 PDF 后缀。

    Args: filename。
    """
    head, dot, _tail = filename.rpartition(".")
    return f"{head if dot and head else filename}.pdf"
