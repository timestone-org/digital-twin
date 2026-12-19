"""看一块原文，连前后各一块：给对话面的「看上下文」用。

⚠ 这一层是对话模块能碰到知识库表的**唯一入口**：跨功能模块只走 services
公开面（结构闸守着），让它自己去 `select` 块表等于两个模块的表结构从此绑死。
"""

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

# 前后各带几块
NEIGHBOURS = 1


def _locator_out(raw: dict[str, Any]) -> LocatorOut:
    """还原定位：同页清空 page_end 并补齐可读 label。Args: raw。"""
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
    """一块原文与它的前后文。"""

    # 这一块属于哪个库。⚠ 一并带出来不是为了显示：对话面要拿它判这一块在不在
    # 这次对话的范围里，而 `chunk_id` 可以是模型从历史消息里翻出来的
    base_id: uuid.UUID
    document_id: uuid.UUID
    document_title: str
    heading_path: str
    locator: dict[str, Any]
    before: tuple[str, ...]
    text: str
    after: tuple[str, ...]

    def citation_location(self) -> LocatorOut:
        """还原原件里的页码、表格或标题路径。"""
        return _locator_out(self.locator)


async def read_around(
    session: AsyncSession, chunk_id: uuid.UUID
) -> ChunkContext | None:
    """这一块连前后各 `NEIGHBOURS` 块；没有这一块给 `None`。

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
