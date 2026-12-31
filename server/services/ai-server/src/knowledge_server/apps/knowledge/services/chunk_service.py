"""知识原块及其前后上下文与正文窗口的读取服务。"""

import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.errors import ChunkNotFound
from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.schemas.chunk import (
    ChunkWindowIn,
    ChunkWindowOut,
)
from knowledge_server.apps.knowledge.schemas.search import LocatorOut
from knowledge_server.apps.knowledge.services.parsing.ports import Locator

NEIGHBOURS = 1  # 上下文读取的前后邻块数量


def _locator_out(raw: dict[str, Any]) -> LocatorOut:
    """还原召回片段的原件定位信息。Args: raw。"""
    location = LocatorOut.model_validate(raw)
    page_end = None if location.page_end == location.page else location.page_end
    label = (
        location.label
        or Locator(
            page=location.page,
            page_end=page_end,
            sheet=location.sheet,
            row=location.row,
            path=tuple(location.path),
        ).label()
    )
    return location.model_copy(update={"page_end": page_end, "label": label})


@dataclass(frozen=True)
class ChunkContext:
    """知识原块正文及其前后邻块上下文。"""

    base_id: uuid.UUID
    document_id: uuid.UUID
    document_title: str
    heading_path: str
    locator: dict[str, Any]
    before: tuple[str, ...]
    text: str
    after: tuple[str, ...]

    def citation_location(self) -> LocatorOut:
        """还原原件中的引用定位信息。"""
        return _locator_out(self.locator)


async def read_around(
    session: AsyncSession, chunk_id: uuid.UUID
) -> ChunkContext | None:
    """读取指定知识块及其前后邻块上下文，不存在时返回 None。

    Args: session, chunk_id。
    """
    rows = await crud.chunk.chunks_by_ids(session, [chunk_id])
    if not rows:
        return None
    row = rows[0]
    around = await session.execute(
        select(KnowledgeChunk)
        .where(
            KnowledgeChunk.document_id == row.document_id,
            KnowledgeChunk.ordinal >= row.ordinal - NEIGHBOURS,
            KnowledgeChunk.ordinal <= row.ordinal + NEIGHBOURS,
            KnowledgeChunk.id != row.id,
        )
        .order_by(KnowledgeChunk.ordinal.asc())
    )
    neighbours = list(around.scalars().all())
    title = await session.execute(
        select(KnowledgeDocument.title).where(
            KnowledgeDocument.id == row.document_id
        )
    )
    return ChunkContext(
        base_id=row.base_id,
        document_id=row.document_id,
        document_title=str(title.scalar_one_or_none() or ""),
        heading_path=row.heading_path,
        locator=row.locator_json,
        before=tuple(
            one.text for one in neighbours if one.ordinal < row.ordinal
        ),
        text=row.text,
        after=tuple(
            one.text for one in neighbours if one.ordinal > row.ordinal
        ),
    )


async def read_window(
    session: AsyncSession,
    base_id: uuid.UUID,
    chunk_id: uuid.UUID,
    window: ChunkWindowIn,
) -> ChunkWindowOut:
    """按所属库与原块标识读取正文及续读位置。

    Args: session, base_id, chunk_id, window。
    """
    part = await crud.chunk.read_slice(
        session, base_id, chunk_id, window.offset, window.limit
    )
    if part is None:
        raise ChunkNotFound("知识块不存在，请重新检索取得当前块身份")
    following = window.offset + len(part.text)
    more = following < part.total_chars
    return ChunkWindowOut(
        base_id=base_id,
        chunk_id=chunk_id,
        document_title=part.title,
        heading_path=part.heading,
        locator=_locator_out(part.locator),
        text=part.text,
        offset=window.offset,
        total_chars=part.total_chars,
        has_more=more,
        next_offset=following if more else None,
    )
