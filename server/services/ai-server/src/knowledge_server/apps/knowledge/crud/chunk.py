"""提供知识块数据访问能力，不负责事务提交。"""

import uuid
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from typing import Any

from sqlalchemy import Integer, String, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud import content_lock
from knowledge_server.apps.knowledge.crud.session_route import (
    is_split_vector,
    purge_chunk_vectors,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.services.chunking import Chunk


async def replace_chunks(
    session: AsyncSession,
    base_id: uuid.UUID,
    document_id: uuid.UUID,
    chunks: Sequence[Chunk],
) -> list[uuid.UUID]:
    """整体替换指定文档的知识块并返回新块 ID 列表。

    Args: session, base_id, document_id, chunks。
    """
    await content_lock.base(session, base_id)
    if is_split_vector(session):
        old_chunk_ids = list(
            (
                await session.scalars(
                    select(KnowledgeChunk.id).where(
                        KnowledgeChunk.document_id == document_id
                    )
                )
            ).all()
        )
        await purge_chunk_vectors(session, old_chunk_ids)
    await session.execute(
        delete(KnowledgeChunk).where(KnowledgeChunk.document_id == document_id)
    )
    rows = [
        KnowledgeChunk(
            base_id=base_id,
            document_id=document_id,
            ordinal=one.ordinal,
            text=one.text,
            locator_json=asdict(one.locator),
            heading_path=one.heading_path,
            token_count=one.token_count,
        )
        for one in chunks
    ]
    session.add_all(rows)
    await session.flush()
    await content_lock.bump_content_revision(session, (base_id,))
    return [one.id for one in rows]


async def chunks_by_ids(
    session: AsyncSession, chunk_ids: Sequence[uuid.UUID]
) -> list[KnowledgeChunk]:
    """按 ID 批量查询知识块（不保证返回顺序与入参一致）。

    Args: session, chunk_ids。
    """
    if not chunk_ids:
        return []
    found = await session.execute(
        select(KnowledgeChunk).where(KnowledgeChunk.id.in_(chunk_ids))
    )
    return list(found.scalars())


async def count_chunks(session: AsyncSession, base_id: uuid.UUID) -> int:
    """统计指定知识库中的知识块总数。

    Args: session, base_id。
    """
    found = await session.execute(
        select(func.count())
        .select_from(KnowledgeChunk)
        .where(KnowledgeChunk.base_id == base_id)
    )
    return int(found.scalar_one())


@dataclass(frozen=True)
class ChunkSlice:
    """原文窗口与引用定位。"""

    title: str
    heading: str
    locator: dict[str, Any]
    text: str
    total_chars: int


async def read_slice(
    session: AsyncSession,
    base_id: uuid.UUID,
    chunk_id: uuid.UUID,
    offset: int,
    limit: int,
) -> ChunkSlice | None:
    """从指定知识库中读取一块原文的字符窗口。

    Args: session, base_id, chunk_id, offset, limit。
    """
    result = await session.execute(
        select(
            KnowledgeDocument.title,
            KnowledgeChunk.heading_path,
            KnowledgeChunk.locator_json,
            func.substr(KnowledgeChunk.text, offset + 1, limit, type_=String),
            func.char_length(KnowledgeChunk.text, type_=Integer),
        )
        .join(
            KnowledgeDocument,
            KnowledgeDocument.id == KnowledgeChunk.document_id,
        )
        .where(
            KnowledgeChunk.id == chunk_id,
            KnowledgeChunk.base_id == base_id,
            KnowledgeDocument.base_id == base_id,
        )
    )
    row = result.tuples().one_or_none()
    return ChunkSlice(*row) if row is not None else None
