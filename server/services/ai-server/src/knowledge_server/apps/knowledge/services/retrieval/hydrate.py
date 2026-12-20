"""提供召回分块补全为带出处结果对象的能力。"""

import uuid
from collections.abc import Sequence
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.models import KnowledgeDocument
from knowledge_server.apps.knowledge.services.parsing import Locator
from knowledge_server.apps.knowledge.services.retrieval.ports import (
    Fused,
    Hit,
)


def _locator(raw: dict[str, Any]) -> Locator:
    """将持久化定位信息转换为定位对象。Args: raw。"""
    path = cast("list[object]", raw.get("path") or [])
    page = _as_int(raw.get("page"))
    page_end = _as_int(raw.get("page_end"))
    return Locator(
        page=page,
        page_end=None if page_end == page else page_end,
        sheet=str(raw.get("sheet") or ""),
        row=_as_int(raw.get("row")),
        path=tuple(str(one) for one in path),
    )


def _as_int(given: object) -> int | None:
    """提取整型定位数值；非整数时返回空值。Args: given。"""
    return given if isinstance(given, int) else None


async def hydrated(
    session: AsyncSession, ranked: Sequence[Fused], limit: int
) -> tuple[Hit, ...]:
    """按输入顺序将候选分块补全为带出处的检索结果。

    Args: session, ranked, limit。
    """
    wanted = list(ranked)[:limit]
    rows = await crud.chunk.chunks_by_ids(
        session, [one.chunk_id for one in wanted]
    )
    by_id = {row.id: row for row in rows}
    titles = await _titles(session, {row.document_id for row in rows})
    made: list[Hit] = []
    for one in wanted:
        row = by_id.get(one.chunk_id)
        if row is None:
            continue
        made.append(
            Hit(
                chunk_id=row.id,
                document_id=row.document_id,
                document_title=titles.get(row.document_id, ""),
                text=row.text,
                heading_path=row.heading_path,
                locator=_locator(row.locator_json),
                score=one.score,
                why="；".join(one.reasons),
            )
        )
    return tuple(made)


async def _titles(
    session: AsyncSession, document_ids: set[uuid.UUID]
) -> dict[uuid.UUID, str]:
    """批量查询文档标识对应的标题映射。Args: session, document_ids。"""
    if not document_ids:
        return {}
    found = await session.execute(
        select(KnowledgeDocument.id, KnowledgeDocument.title).where(
            KnowledgeDocument.id.in_(document_ids)
        )
    )
    return {row[0]: row[1] for row in found.all()}
