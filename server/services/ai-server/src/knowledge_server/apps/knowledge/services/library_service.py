"""知识库与来源的读写编排。事务边界在这一层持有。

⚠ 建库时**同时建出上传那一路来源**：不建的话，第一次上传要先让用户去
「加一路来源」，而那一步对上传来说毫无意义。上传是每个库的默认能力。
"""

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

# 建库时自动建出来的那一路来源叫什么
UPLOAD_SOURCE_NAME = "文件上传"
_NO_EMBEDDER = NullEmbedder()


@dataclass(frozen=True)
class EmbeddingChoice:
    """建库那一刻此刻接得上的嵌入档。

    ⚠ 由服务端填、不由调用方指定：写错维数的话，整库的向量从第一条起就算不出
    有意义的余弦，而没有任何一处会报错。
    """

    model: str | None
    dimensions: int | None
    identity: str | None = None

    @classmethod
    def of(cls, given: tuple[str | None, int | None]) -> "EmbeddingChoice":
        """从容器报的那两格造一个。

        Args: given。
        """
        return cls(model=given[0], dimensions=given[1])


@dataclass(frozen=True)
class BaseBrief:
    """一个库给模型看的简报：挑库与判断收录范围所需的几格。"""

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
    """列一页库的简报与总数。给对话面的 `kb.list_bases` 用。

    ⚠ `only_ids` 是空集合就一个都不列，是 `None` 才不筛：两者在这里必须分得开，
    否则「这次对话把范围收成了没有一个存在的库」会静默摊成「全部库」。

    Args: session, limit, only_ids（None = 不筛）。
    """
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
    """这几个库各叫什么；查不到的 id 不在结果里——那就是「已经没有这个库了」。

    ⚠ 对话面解析会话范围时用它：只回名字，不回整行。范围要的是「叫什么、还在
    不在」两件事，多给一行库就是多一条别的模块能依赖上的字段。

    Args: session, base_ids。
    """
    return await crud.knowledge_base.names_of(session, base_ids)


async def base_page(
    session: AsyncSession,
    rows: Sequence[KnowledgeBase],
    params: PageParams,
    total: int,
    embedder: Embedder = _NO_EMBEDDER,
) -> Page[KnowledgeBaseOut]:
    """一页库连各自的文档数。

    ⚠ 一次查完这一页各库的文档数，**不逐个库查**：这一格只是列表上的一行字，
    逐个查就是十来个往返。

    ⚠ 这一格原来恒为 0：界面上每个库都写着「0 份文档」，而库里明明有东西。
    契约里有这一格、界面也在画它，只有取值那一步没接上——一个「合法的 0」
    typecheck 与用例都拦不住。

    Args: session, rows, params, total。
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
    """一行库摊成出参。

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
    """一行来源摊成出参。

    Args: row。
    """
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
    """列出活动来源，并告知是否还能更换记录标识。Args: session, base_id。"""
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
    """建一个库，并顺手建出上传那一路来源。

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
    """取一个库；没有就抛。

    ⚠ 404 同时覆盖「不存在」与「无权看见」：id 是可枚举的，用 403 区分这两件
    事等于逐个 id 回答「这一条确实存在」。

    Args: session, base_id。
    """
    row = await crud.knowledge_base.get_base(session, base_id)
    if row is None:
        raise KnowledgeBaseNotFound("知识库不存在")
    return row


async def is_empty(session: AsyncSession, base_id: uuid.UUID) -> bool:
    """判断库是否尚无文档，已删除的库仍报不存在。Args: session, base_id。"""
    if await crud.document.has_documents(session, base_id):
        return False
    await read_base(session, base_id)
    return True


async def base_details(
    session: AsyncSession, row: KnowledgeBase, embedder: Embedder
) -> KnowledgeBaseOut:
    """显示当前库的文档数和索引状态。Args: session, row, embedder。"""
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
    """更新知识库管理元数据。Args: session, base_id, body, embedder。"""
    row = await crud.knowledge_base.update_metadata(
        session, base_id, body.name, body.description
    )
    if row is None:
        raise KnowledgeBaseNotFound("知识库不存在")
    return await base_details(session, row, embedder)


async def add_source(
    session: AsyncSession, base_id: uuid.UUID, body: SourceIn
) -> SourceOut:
    """给一个库加一路来源。

    Args: session, base_id, body。
    """
    await read_base(session, base_id)
    validate_source_config(body.kind, body.config)
    row = await crud.source.insert_source(
        session, base_id, body.kind, body.name, body.config
    )
    return source_out(row)


async def drop_base(
    session: AsyncSession, store: ObjectStore, base_id: uuid.UUID
) -> None:
    """删一个库：先删行，提交之后再清这个库名下的全部原件。

    ⚠ 顺序不能反，理由与删文档同源：先清对象再删行的话，删行失败会留下一整个
    库指着一堆不存在的原件，而它看起来是个正常的库。

    ⚠ 清对象挂在提交之后：事务里禁做外部 IO。清失败只留下一堆没人引用的字节，
    不影响正确性。

    Args: session, store, base_id。
    """
    await read_base(session, base_id)
    await crud.knowledge_base.delete_base(session, base_id)
    prefix = base_prefix(base_id)

    async def sweep() -> None:
        await store.delete_prefix(prefix)

    after_commit(session, sweep)
