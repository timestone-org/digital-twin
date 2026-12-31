"""编排来源分页拉取、原件准备、记录登记与失败补偿。"""

import asyncio
import hashlib
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.errors import (
    SourceNotFound,
    SourceSyncConflict,
)
from knowledge_server.apps.knowledge.schemas import SyncOut
from knowledge_server.apps.knowledge.services import (
    document_service,
    ingest_queue,
    source_versions,
)
from knowledge_server.apps.knowledge.services.sources import (
    DiscoveredItem,
    KnowledgeSource,
    document_key,
    source_for,
    suffix_of,
)
from knowledge_server.settings import DEFAULT_INGEST_CLAIM_IDLE_MS
from lib.errors import AppError
from lib.logging import get_logger
from lib.objectstore import ObjectStore
from lib.stream import StreamGroup, StreamLike
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow

_logger = get_logger("knowledge.sync")
MAX_PAGES = 20  # 单次同步最大翻页数
MAX_SYNC_DURATION_S = 90.0  # 单次同步时间预算秒数
Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]


@dataclass(frozen=True)
class SyncOutcome:
    """表示单次来源同步的结果摘要。"""

    registered: int
    skipped: int
    has_more: bool
    error: str = ""


@dataclass(frozen=True)
class SyncDeps:
    """封装来源同步所需的依赖与运行上限。"""

    sources: tuple[KnowledgeSource, ...]
    store: ObjectStore
    stream: StreamLike
    group: StreamGroup
    max_pages: int = MAX_PAGES
    max_duration_s: float = MAX_SYNC_DURATION_S
    monotonic: Callable[[], float] = time.monotonic
    pending_retry_after: timedelta = timedelta(
        milliseconds=DEFAULT_INGEST_CLAIM_IDLE_MS
    )


@dataclass(frozen=True)
class _SourceState:
    """保存待同步来源的配置与游标快照。"""

    id: uuid.UUID
    base_id: uuid.UUID
    kind: str
    config: Mapping[str, object]
    cursor: str | None
    synced_at: datetime | None


@dataclass(frozen=True)
class _Batch:
    """保存单批准备完成的待登记条目与下一页游标。"""

    documents: tuple[source_versions.SourceItem, ...]
    cursor: str | None


async def _read_state(sessions: Sessions, source_id: uuid.UUID) -> _SourceState:
    """读取指定来源的当前配置与游标状态。

    Args: sessions, source_id。
    """
    async with sessions() as session:
        source = await crud.source.get_source(session, source_id)
        if source is None:
            raise SourceNotFound("这一路来源不存在")
        return _SourceState(
            source.id,
            source.base_id,
            source.kind,
            dict(source.config_json),
            source.sync_cursor,
            source.last_synced_at,
        )


def _document_write(
    source: _SourceState, item: DiscoveredItem
) -> crud.document.DocumentWrite:
    """根据来源条目构建文档写入参数。

    Args: source, item。
    """
    document_id = uuid7()
    key = document_key(
        source.base_id, document_id, suffix_of(item.title) or ".md"
    )
    return crud.document.DocumentWrite(
        document_id=document_id,
        base_id=source.base_id,
        source_id=source.id,
        external_ref=key,
        title=item.title,
        media_type=item.media_type,
        object_key=key,
        byte_size=item.byte_size,
        content_hash=hashlib.sha256(item.content).hexdigest(),
    )


async def _prepare(
    deps: SyncDeps, source: _SourceState, keys: list[str]
) -> _Batch:
    """分页发现来源条目并上传原件快照。

    Args: deps, source, keys。
    """
    picked = source_for(source.kind, deps.sources)
    cursor = source.cursor
    documents: list[source_versions.SourceItem] = []
    started = deps.monotonic()
    for _ in range(deps.max_pages):
        page = await picked.discover(source.config, cursor)
        for item in page.items:
            write = _document_write(source, item)
            keys.append(write.object_key)
            await deps.store.put_bytes(
                write.object_key,
                item.content,
                content_type=item.media_type or "text/markdown",
            )
            documents.append(
                source_versions.SourceItem(item.external_ref, write)
            )
        cursor = page.cursor
        if cursor is None:
            break
        if deps.monotonic() - started >= deps.max_duration_s:
            break
    return _Batch(tuple(documents), cursor)


async def _register(
    session: AsyncSession, deps: SyncDeps, item: source_versions.SourceItem
) -> bool:
    """登记来源条目并在需要时投递摄取任务。

    Args: session, deps, item。
    """
    result = await source_versions.observe(
        session, item, deps.pending_retry_after
    )
    if result.queued is not None:
        document_service.queue_ingest(
            session,
            deps.stream,
            ingest_queue.source_version_group(deps.group),
            document_service.document_out(result.queued),
            result.queued.ingest_generation,
        )
    return result.is_changed


def _matches(
    current: crud.source.KnowledgeSource, expected: _SourceState
) -> bool:
    """校验来源配置与游标是否仍与快照一致。

    Args: current, expected。
    """
    return (
        current.base_id,
        current.kind,
        current.config_json,
        current.sync_cursor,
        current.last_synced_at,
    ) == (
        expected.base_id,
        expected.kind,
        expected.config,
        expected.cursor,
        expected.synced_at,
    )


async def _save(
    sessions: Sessions, deps: SyncDeps, source: _SourceState, batch: _Batch
) -> SyncOutcome:
    """登记本批来源文档并推进同步游标。

    Args: sessions, deps, source, batch。
    """
    async with sessions() as session:
        current = await crud.source.get_source(
            session, source.id, is_locked=True
        )
        if current is None:
            raise SourceNotFound("这一路来源不存在")
        if not _matches(current, source):
            raise SourceSyncConflict(
                "这一路来源的配置或同步结果已更新，请刷新后重新同步"
            )
        registered = 0
        observed: dict[str, str] = {}
        for item in batch.documents:
            previous = observed.setdefault(
                item.record_key, item.write.content_hash
            )
            if previous != item.write.content_hash:
                raise SourceSyncConflict(
                    "本次同步中同一记录出现不同内容，请重新同步"
                )
            if await _register(session, deps, item):
                registered += 1
        await crud.source.mark_synced(
            session, source.id, batch.cursor, utcnow()
        )
    return SyncOutcome(
        registered, len(batch.documents) - registered, batch.cursor is not None
    )


async def _cleanup(
    sessions: Sessions, store: ObjectStore, keys: Sequence[str]
) -> None:
    """清理未被文档记录引用的临时原件对象。

    Args: sessions, store, keys。
    """
    if not keys:
        return
    try:
        async with sessions() as session:
            owned = await crud.document.owned_object_keys(session, keys)
    except Exception as error:
        _logger.warning(
            "sync_cleanup_unconfirmed",
            "无法核对原件归属，保留快照待清理",
            error_type=type(error).__name__,
        )
        return
    for key in keys:
        if key in owned:
            continue
        try:
            await store.delete(key)
        except Exception as error:
            _logger.warning(
                "sync_orphan_left",
                "未登记的来源原件清理失败",
                key=key,
                error_type=type(error).__name__,
            )


def _failure_reason(error: Exception | asyncio.CancelledError) -> str:
    """将同步异常转换为可展示的安全失败说明。

    Args: error。
    """
    if isinstance(error, asyncio.CancelledError):
        return "来源同步已取消，请重新同步"
    if isinstance(error, AppError):
        return error.message[:500]
    return "来源同步未完成，请稍后重新同步"


async def _finish(
    sessions: Sessions,
    deps: SyncDeps,
    source: _SourceState,
    keys: Sequence[str],
    reason: str,
) -> None:
    """清理未登记原件并在失败时记录原因。

    Args: sessions, deps, source, keys, reason。
    """
    await _cleanup(sessions, deps.store, keys)
    if not reason:
        return
    try:
        async with sessions() as session:
            current = await crud.source.get_source(
                session, source.id, is_locked=True
            )
            if current is not None and _matches(current, source):
                await crud.source.mark_sync_failed(
                    session, source.id, reason, source.synced_at
                )
    except Exception as error:
        _logger.warning(
            "sync_failure_record_failed",
            "来源同步失败说明未能落库",
            source_id=str(source.id),
            error_type=type(error).__name__,
        )


async def _settle(
    sessions: Sessions,
    deps: SyncDeps,
    source: _SourceState,
    keys: Sequence[str],
    reason: str = "",
) -> None:
    """确保同步收尾清理在取消场景下也能执行完成。

    Args: sessions, deps, source, keys, reason。
    """
    cleanup = asyncio.create_task(_finish(sessions, deps, source, keys, reason))
    is_cancelled = False
    while not cleanup.done():
        try:
            await asyncio.shield(cleanup)
        except asyncio.CancelledError:
            is_cancelled = True
    cleanup.result()
    if is_cancelled:
        raise asyncio.CancelledError


def sync_out(made: SyncOutcome) -> SyncOut:
    """将同步结果摘要转换为响应结构。

    Args: made。
    """
    return SyncOut(
        registered=made.registered, skipped=made.skipped, has_more=made.has_more
    )


async def sync_source(
    sessions: Sessions, deps: SyncDeps, source_id: uuid.UUID
) -> SyncOutcome:
    """执行单次来源同步，完成原件准备、记录登记与异常清理。

    Args: sessions, deps, source_id。
    """
    source = await _read_state(sessions, source_id)
    keys: list[str] = []
    try:
        batch = await _prepare(deps, source, keys)
        made = await _save(sessions, deps, source, batch)
    except (Exception, asyncio.CancelledError) as error:
        await _settle(sessions, deps, source, keys, _failure_reason(error))
        raise
    await _settle(sessions, deps, source, keys)
    return made
