"""编排文档从认领、解析、切块、向量化到发布或失败的完整摄取流程。"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from concurrent.futures import Executor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.errors import IngestFailed
from knowledge_server.apps.knowledge.services import (
    docx_preview,
    ingest_figures,
    ingest_vectors,
)
from knowledge_server.apps.knowledge.services.chunking import (
    Chunk,
    ChunkLimits,
    chunker_for,
    limits_for,
    oversized,
)
from knowledge_server.apps.knowledge.services.embedding import Embedder
from knowledge_server.apps.knowledge.services.embedding.space import for_base
from knowledge_server.apps.knowledge.services.indexing import (
    IndexPair,
)
from knowledge_server.apps.knowledge.services.parse_pool import RecyclingPool
from knowledge_server.apps.knowledge.services.parsing import (
    ExternalParseFailed,
    ExternalParserBackend,
    ParsedDocument,
    RawItem,
    UnsupportedRawItem,
    external_for,
    parse_local,
)
from knowledge_server.apps.knowledge.services.sources import (
    PLATFORM_KIND,
    UPLOAD_KIND,
    KnowledgeSource,
    UnknownSource,
    source_for,
)
from knowledge_server.settings import (
    DEFAULT_CHUNK_MIN_TOKENS,
    DEFAULT_CHUNK_OVERLAP_CHARS,
    DEFAULT_EXTERNAL_PARSE_TIMEOUT_S,
)
from lib.errors import AppError
from lib.logging import get_logger
from lib.objectstore import ObjectStore

_logger = get_logger("knowledge.ingest")

__all__ = ["IngestDeps", "IngestFailed", "Sessions", "ingest", "mark_failed"]

# 异步会话工厂类型
Sessions = ingest_figures.Sessions

# 模型目录刷新回调类型
Refresh = Callable[[], Awaitable[object]]


async def _no_refresh() -> None:
    """跳过模型目录刷新的空操作回调。"""


@dataclass(frozen=True)
class IngestDeps:
    """文档摄取流程所需的依赖与运行参数。"""

    sources: tuple[KnowledgeSource, ...]
    embedder: Embedder
    indexes: IndexPair
    pool: Executor
    store: ObjectStore | None
    parse_timeout_s: float
    batch_size: int = 16
    chunk_min_tokens: int = DEFAULT_CHUNK_MIN_TOKENS
    chunk_overlap_chars: int = DEFAULT_CHUNK_OVERLAP_CHARS
    refresh: Refresh = _no_refresh
    external_parsers: Callable[[], tuple[ExternalParserBackend, ...]] = tuple
    external_parse_timeout_s: float = DEFAULT_EXTERNAL_PARSE_TIMEOUT_S
    previewer: docx_preview.DocumentPreviewer | None = None


@dataclass(frozen=True)
class _Pending:
    """摄取流程流转使用的待处理文档摘要。"""

    document_id: uuid.UUID
    base_id: uuid.UUID
    source_id: uuid.UUID
    external_ref: str
    object_key: str
    generation: uuid.UUID | None
    saved_chunk_count: int


async def _raw_of(
    sessions: Sessions, deps: IngestDeps, document: _Pending
) -> RawItem:
    """按文档所属来源获取原始文档内容。Args: sessions, deps, document。"""
    async with sessions() as session:
        source = await crud.source.get_source(
            session, document.source_id, should_include_detached=True
        )
        if source is None:
            raise IngestFailed("这份文档所属的来源已经不在了")
        kind = source.kind
        config = dict(source.config_json)
    try:
        if kind == PLATFORM_KIND:
            return await _snapshot_of(deps, document)
        return await source_for(kind, deps.sources).fetch(
            config, document.external_ref
        )
    except UnknownSource as error:
        raise IngestFailed(str(error)) from error
    except FileNotFoundError as error:
        raise IngestFailed("原件已经不在对象存储里了") from error
    except AppError as error:
        if error.is_retryable:
            raise
        raise IngestFailed(error.message) from error


async def _snapshot_of(deps: IngestDeps, document: _Pending) -> RawItem:
    """读取同步登记的平台来源原件快照。Args: deps, document。"""
    if not document.object_key:
        raise IngestFailed("平台来源的原件快照未登记")
    raw = await source_for(UPLOAD_KIND, deps.sources).fetch(
        {}, document.object_key
    )
    if not raw.content:
        raise IngestFailed("平台来源的原件快照为空")
    return raw


async def _parsed_locally(deps: IngestDeps, raw: RawItem) -> ParsedDocument:
    """在本地执行器中解析文档并处理超时与中断。Args: deps, raw。"""
    loop = asyncio.get_running_loop()
    try:
        async with asyncio.timeout(deps.parse_timeout_s):
            return await loop.run_in_executor(deps.pool, parse_local, raw)
    except TimeoutError as error:
        if isinstance(deps.pool, RecyclingPool):
            deps.pool.recycle()
        raise IngestFailed("解析超时，这份文档可能过大") from error
    except BrokenProcessPool as error:
        if isinstance(deps.pool, RecyclingPool):
            deps.pool.recycle()
        raise IngestFailed("文档解析进程异常中断，请检查文档格式") from error
    except asyncio.CancelledError:
        if isinstance(deps.pool, RecyclingPool):
            deps.pool.recycle()
        raise
    except UnsupportedRawItem as error:
        raise IngestFailed(str(error)) from error


async def _parsed_remotely(
    backend: ExternalParserBackend, deps: IngestDeps, raw: RawItem
) -> ParsedDocument:
    """调用外部解析后端解析文档。Args: backend, deps, raw。"""
    try:
        async with asyncio.timeout(deps.external_parse_timeout_s):
            return await backend.parse_remote(
                raw, deps.external_parse_timeout_s
            )
    except TimeoutError as error:
        raise IngestFailed(
            f"外部解析服务 {backend.name} 没在限时内给出结果"
        ) from error
    except ExternalParseFailed as error:
        raise IngestFailed(str(error)) from error


async def _parsed(deps: IngestDeps, raw: RawItem) -> ParsedDocument:
    """分派原始文档至对应的解析后端。Args: deps, raw。"""
    backend = external_for(raw, deps.external_parsers())
    if backend is None:
        return await _parsed_locally(deps, raw)
    return await _parsed_remotely(backend, deps, raw)


async def _previewed(
    deps: IngestDeps, document: _Pending, raw: RawItem
) -> None:
    """尽力生成并保存文档预览派生物。Args: deps, document, raw。"""
    await docx_preview.generate_preview(
        deps.previewer,
        deps.store,
        (document.base_id, document.document_id),
        raw,
    )


def _limits(deps: IngestDeps) -> ChunkLimits:
    """计算本次摄取的分块长度限制。Args: deps。"""
    return limits_for(
        deps.embedder.max_input_tokens,
        deps.chunk_min_tokens,
        deps.chunk_overlap_chars,
    )


def _chunked(
    document: ParsedDocument, chunker: str, limits: ChunkLimits
) -> tuple[Chunk, ...]:
    """切分解析结果并校验分块非空且不超限。Args: document, chunker, limits。"""
    made = chunker_for(chunker).split(document, limits)
    if not made:
        raise IngestFailed(
            "没有从这份原件里解出任何文字：可能是空白文件、纯图片或扫描件"
        )
    over = oversized(made, limits)
    if over:
        raise IngestFailed(
            f"切出来的 {len(over)} 块超过了嵌入档一次吃得下的长度"
            f"（上限 {limits.max_tokens}，最长的一块 "
            f"{max(one.token_count for one in over)}）。"
            "多半是 KNOWLEDGE_EMBEDDING_MAX_INPUT_TOKENS 配得比模型的窗口大"
        )
    return made


async def _claimed(
    sessions: Sessions,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
) -> _Pending | None:
    """认领待摄取文档并返回流转摘要。

    Args: sessions, document_id, generation。
    """
    async with sessions() as session:
        row = await crud.document.claim_ingest(session, document_id, generation)
        if row is None:
            return None
        return _Pending(
            document_id=row.id,
            base_id=row.base_id,
            source_id=row.source_id,
            external_ref=row.external_ref,
            object_key=row.object_key,
            generation=row.ingest_generation,
            saved_chunk_count=(
                row.chunk_count
                if row.source_revision_state in ("current", "pending")
                else 0
            ),
        )


async def _embeddable(
    sessions: Sessions, deps: IngestDeps, base_id: uuid.UUID
) -> None:
    """刷新目录并校验当前是否具备可用嵌入能力。

    Args: sessions, deps, base_id。
    """
    await deps.refresh()
    if deps.embedder.can_embed:
        return
    async with sessions() as session:
        base = await crud.knowledge_base.get_base(session, base_id)
        if base is not None and for_base(base, deps.embedder) is not None:
            return
    raise IngestFailed(
        "这套部署此刻算不出向量：模型目录里没有给「知识库嵌入」这个用途"
        "分配可用的模型。配好之后按「重新解析」"
    )


async def ingest(
    sessions: Sessions,
    deps: IngestDeps,
    document_id: uuid.UUID,
    generation: uuid.UUID | None = None,
) -> str:
    """执行文档摄取流程并返回终态。

    Args: sessions, deps, document_id, generation。
    """
    document = await _claimed(sessions, document_id, generation)
    if document is None:
        _logger.info(
            "ingest_skipped",
            "文档已被删、已到终态或消息期次已过，跳过",
            document_id=str(document_id),
        )
        return "skipped"
    publisher = ingest_vectors.Publisher(
        sessions, deps.embedder, deps.batch_size, deps.store
    )
    source = ingest_vectors.Source(
        document.base_id, document.document_id, document.generation
    )
    if document.saved_chunk_count:
        await deps.refresh()
        return await publisher.rebuild(source, document.saved_chunk_count)
    await _embeddable(sessions, deps, document.base_id)
    raw = await _raw_of(sessions, deps, document)
    await _previewed(deps, document, raw)
    parsed = await _parsed(deps, raw)
    async with sessions() as session:
        if not await crud.document.mark_ingest_status(
            session, document.document_id, document.generation, "chunking"
        ):
            return "skipped"
    chunks = _chunked(parsed, "", _limits(deps))
    _logger.info(
        "ingest_chunked",
        "切块完成",
        document_id=str(document.document_id),
        chunks=len(chunks),
        max_tokens=max((one.token_count for one in chunks), default=0),
    )
    return await publisher.publish_chunks(source, chunks, parsed)


async def mark_failed(
    sessions: Sessions,
    document_id: uuid.UUID,
    reason: str,
    generation: uuid.UUID | None = None,
) -> None:
    """将文档标记为失败并记录对外可读原因。

    Args: sessions, document_id, reason, generation。
    """
    async with sessions() as session:
        await crud.document.mark_ingest_status(
            session, document_id, generation, "failed", reason
        )
