"""提供文档图片及块—图关联数据访问能力，不负责事务提交。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.models import (
    KnowledgeChunkFigure,
    KnowledgeFigure,
)


@dataclass(frozen=True)
class FigureWrite:
    """写入文档图片记录所需的参数。"""

    ordinal: int
    kind: str
    page: int | None
    caption: str
    object_key: str
    media_type: str
    byte_size: int
    content_hash: str
    bbox: dict[str, int]


async def replace_figures(
    session: AsyncSession,
    base_id: uuid.UUID,
    document_id: uuid.UUID,
    rows: Sequence[FigureWrite],
) -> dict[str, uuid.UUID]:
    """整体替换指定文档的图片记录并返回内容哈希到图片 ID 的映射。

    Args: session, base_id, document_id, rows。
    """
    await session.execute(
        delete(KnowledgeFigure).where(
            KnowledgeFigure.document_id == document_id
        )
    )
    made = [
        KnowledgeFigure(
            base_id=base_id,
            document_id=document_id,
            ordinal=one.ordinal,
            kind=one.kind,
            page=one.page,
            caption=one.caption,
            object_key=one.object_key,
            media_type=one.media_type,
            byte_size=one.byte_size,
            content_hash=one.content_hash,
            bbox_json=one.bbox,
        )
        for one in rows
    ]
    session.add_all(made)
    await session.flush()
    return {one.content_hash: one.id for one in made}


async def link_figures(
    session: AsyncSession, links: Sequence[tuple[uuid.UUID, uuid.UUID, int]]
) -> int:
    """批量写入知识块与图片的关联记录并返回写入行数。

    Args: session, links。
    """
    if not links:
        return 0
    session.add_all(
        [
            KnowledgeChunkFigure(
                chunk_id=chunk_id, figure_id=figure_id, ordinal=at
            )
            for chunk_id, figure_id, at in links
        ]
    )
    await session.flush()
    return len(links)


async def get_figure(
    session: AsyncSession, document_id: uuid.UUID, figure_id: uuid.UUID
) -> KnowledgeFigure | None:
    """按文档 ID 与图片 ID 查询图片记录。

    Args: session, document_id, figure_id。
    """
    found = await session.execute(
        select(KnowledgeFigure).where(
            KnowledgeFigure.id == figure_id,
            KnowledgeFigure.document_id == document_id,
        )
    )
    return found.scalar_one_or_none()


async def figures_of_document(
    session: AsyncSession, document_id: uuid.UUID
) -> list[KnowledgeFigure]:
    """按序号查询指定文档的全部图片。

    Args: session, document_id。
    """
    found = await session.execute(
        select(KnowledgeFigure)
        .where(KnowledgeFigure.document_id == document_id)
        .order_by(KnowledgeFigure.ordinal)
    )
    return list(found.scalars())


async def figures_of_chunks(
    session: AsyncSession, chunk_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, list[KnowledgeFigure]]:
    """批量查询各知识块关联的图片列表。

    Args: session, chunk_ids。
    """
    if not chunk_ids:
        return {}
    found = await session.execute(
        select(KnowledgeChunkFigure.chunk_id, KnowledgeFigure)
        .join(
            KnowledgeFigure,
            KnowledgeFigure.id == KnowledgeChunkFigure.figure_id,
        )
        .where(KnowledgeChunkFigure.chunk_id.in_(chunk_ids))
        .order_by(KnowledgeChunkFigure.ordinal)
    )
    made: dict[uuid.UUID, list[KnowledgeFigure]] = {}
    for chunk_id, figure in found.all():
        made.setdefault(chunk_id, []).append(figure)
    return made
