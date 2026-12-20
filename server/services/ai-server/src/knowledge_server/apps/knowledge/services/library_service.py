"""提供知识库及文档来源的创建、查询、更新与删除编排能力。"""

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.errors import (
    KnowledgeBaseNotFound,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeSource,
)
from knowledge_server.apps.knowledge.schemas import (
    KnowledgeBaseIn,
    KnowledgeBaseMetadataIn,
    KnowledgeBaseOut,
    SourceIn,
    SourceOut,
)
from knowledge_server.apps.knowledge.schemas.source_config import (
    validate_source_config,
)
from knowledge_server.apps.knowledge.services.embedding import (
    Embedder,
    NullEmbedder,
)
from knowledge_server.apps.knowledge.services.embedding.space import (
    status as vector_status,
)
from knowledge_server.apps.knowledge.services.sources import (
    UPLOAD_KIND,
    base_prefix,
)
from lib.db import after_commit
from lib.objectstore import ObjectStore
from lib.web import Page, PageParams

UPLOAD_SOURCE_NAME = "文件上传"  # 默认上传来源名称
_NO_EMBEDDER = NullEmbedder()  # 默认空嵌入器实例


@dataclass(frozen=True)
class EmbeddingChoice:
    """创建知识库时绑定的嵌入模型配置。"""

    model: str | None
    dimensions: int | None
    identity: str | None = None

    @classmethod
    def of(cls, given: tuple[str | None, int | None]) -> "EmbeddingChoice":
        """从模型与维度二元组构造嵌入配置。Args: given。"""
        return cls(model=given[0], dimensions=given[1])


@dataclass(frozen=True)
class BaseBrief:
    """供检索与对话选择的知识库摘要信息。"""

    id: uuid.UUID
    name: str
    description: str
    strategy: str
    is_indexed: bool
    document_count: int = 0
    documents_preview: tuple[str, ...] = ()


async def brief_bases(
    session: AsyncSession,
    *,
    limit: int,
    only_ids: Collection[uuid.UUID] | None = None,
) -> tuple[list[BaseBrief], int]:
    """查询知识库摘要列表及总数。Args: session, limit, only_ids。"""
    rows, total = await crud.knowledge_base.list_bases(
        session, offset=0, limit=limit, only_ids=only_ids
    )
    summaries = await crud.document.ready_summaries_by_base(
        session, [one.id for one in rows]
    )
    return (
        [
            BaseBrief(
                id=one.id,
                name=one.name,
                description=one.description,
                strategy=one.retrieval_strategy,
                is_indexed=one.embedding_space_id is not None,
                document_count=summaries.get(one.id, (0, ()))[0],
                documents_preview=summaries.get(one.id, (0, ()))[1],
            )
            for one in rows
        ],
        total,
    )


async def base_names(
    session: AsyncSession, base_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, str]:
    """按标识批量查询知识库名称。Args: session, base_ids。"""
    return await crud.knowledge_base.names_of(session, base_ids)


async def base_page(
    session: AsyncSession,
    rows: Sequence[KnowledgeBase],
    params: PageParams,
    total: int,
    embedder: Embedder = _NO_EMBEDDER,
) -> Page[KnowledgeBaseOut]:
    """组装包含文档统计与向量状态的知识库分页结果。

    Args: session, rows, params, total, embedder。
    """
    counts = await crud.document.counts_by_base(
        session, [one.id for one in rows]
    )
    unverified = await crud.knowledge_base.unverified_vectors(
        session,
        [
            row.id
            for row in rows
            if row.embedding_space_id is None
            and row.embedding_model is None
            and counts.get(row.id, 0) > 0
        ],
    )
    return Page[KnowledgeBaseOut](
        items=[
            base_out(one, counts.get(one.id, 0), embedder, one.id in unverified)
            for one in rows
        ],
        page=params.page,
        size=params.size,
        total=total,
    )


def base_out(
    row: KnowledgeBase,
    document_count: int,
    embedder: Embedder = _NO_EMBEDDER,
    has_legacy_vectors: bool = False,
) -> KnowledgeBaseOut:
    """将知识库模型转换为输出结构。

    Args: row, document_count, embedder, has_legacy_vectors。
    """
    return KnowledgeBaseOut(
        id=row.id,
        name=row.name,
        description=row.description,
        retrieval_strategy=row.retrieval_strategy,
        embedding_model=row.embedding_model,
        dimensions=row.dimensions,
        vector_status=(
            "legacy_unverified"
            if has_legacy_vectors
            else (
                vector_status(row, embedder) if document_count else "unindexed"
            )
        ),
        owner_id=row.owner_id,
        document_count=document_count,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def source_out(row: KnowledgeSource, has_imported: bool = False) -> SourceOut:
    """将来源模型转换为输出结构。Args: row, has_imported。"""
    return SourceOut(
        can_change_identity=row.kind == "platform" and not has_imported,
        id=row.id,
        base_id=row.base_id,
        kind=row.kind,
        name=row.name,
        config=dict(row.config_json),
        last_synced_at=row.last_synced_at,
        last_error=row.last_error,
        created_at=row.created_at,
    )


async def list_sources(
    session: AsyncSession, base_id: uuid.UUID
) -> list[SourceOut]:
    """列出知识库活动来源及其标识可变更状态。Args: session, base_id。"""
    await read_base(session, base_id)
    rows = await crud.source.list_sources(session, base_id)
    imported = await crud.source.imported_sources(
        session, [row.id for row in rows]
    )
    return [source_out(row, row.id in imported) for row in rows]


async def create_base(
    session: AsyncSession,
    body: KnowledgeBaseIn,
    owner_id: str,
    embedding: EmbeddingChoice,
) -> KnowledgeBaseOut:
    """创建知识库及其默认上传来源。

    Args: session, body, owner_id, embedding。
    """
    row = await crud.knowledge_base.insert_base(
        session,
        crud.knowledge_base.BaseWrite(
            name=body.name,
            description=body.description,
            owner_id=owner_id,
            embedding_model=embedding.model,
            embedding_space_id=embedding.identity,
            dimensions=embedding.dimensions,
            retrieval_strategy=body.retrieval_strategy,
        ),
    )
    await crud.source.insert_source(
        session, row.id, UPLOAD_KIND, UPLOAD_SOURCE_NAME, {}
    )
    return base_out(row, 0)


async def read_base(session: AsyncSession, base_id: uuid.UUID) -> KnowledgeBase:
    """按标识读取知识库，不存在时抛出异常。Args: session, base_id。"""
    row = await crud.knowledge_base.get_base(session, base_id)
    if row is None:
        raise KnowledgeBaseNotFound("知识库不存在")
    return row


async def is_empty(session: AsyncSession, base_id: uuid.UUID) -> bool:
    """判断知识库是否尚未包含文档。Args: session, base_id。"""
    if await crud.document.has_documents(session, base_id):
        return False
    await read_base(session, base_id)
    return True


async def base_details(
    session: AsyncSession, row: KnowledgeBase, embedder: Embedder
) -> KnowledgeBaseOut:
    """返回单个知识库含统计与状态的详情。Args: session, row, embedder。"""
    page = await base_page(
        session, [row], PageParams(page=1, size=1), 1, embedder
    )
    return page.items[0]


async def update_metadata(
    session: AsyncSession,
    base_id: uuid.UUID,
    body: KnowledgeBaseMetadataIn,
    embedder: Embedder,
) -> KnowledgeBaseOut:
    """更新知识库名称与描述元数据。Args: session, base_id, body, embedder。"""
    row = await crud.knowledge_base.update_metadata(
        session, base_id, body.name, body.description
    )
    if row is None:
        raise KnowledgeBaseNotFound("知识库不存在")
    return await base_details(session, row, embedder)


async def add_source(
    session: AsyncSession, base_id: uuid.UUID, body: SourceIn
) -> SourceOut:
    """为知识库新增文档来源配置。Args: session, base_id, body。"""
    await read_base(session, base_id)
    validate_source_config(body.kind, body.config)
    row = await crud.source.insert_source(
        session, base_id, body.kind, body.name, body.config
    )
    return source_out(row)


async def drop_base(
    session: AsyncSession, store: ObjectStore, base_id: uuid.UUID
) -> None:
    """删除知识库并在提交后清理其存储对象。Args: session, store, base_id。"""
    await read_base(session, base_id)
    await crud.knowledge_base.delete_base(session, base_id)
    prefix = base_prefix(base_id)

    async def sweep() -> None:
        """删除知识库前缀下的存储对象。"""
        await store.delete_prefix(prefix)

    after_commit(session, sweep)
