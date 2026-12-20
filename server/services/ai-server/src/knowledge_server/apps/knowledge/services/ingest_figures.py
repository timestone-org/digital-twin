"""提供文档摄取过程中解析图片的存储、元数据持久化与分块关联能力。"""

import hashlib
import uuid
from collections.abc import Callable, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, replace

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud.figure import FigureWrite
from knowledge_server.apps.knowledge.models.figure import CAPTION_MAX_LENGTH
from knowledge_server.apps.knowledge.services.chunking import Chunk
from knowledge_server.apps.knowledge.services.parsing import (
    Figure,
    ParsedDocument,
)
from knowledge_server.apps.knowledge.services.parsing.ooxml_guard import (
    is_safe_figure_media_type,
)
from knowledge_server.apps.knowledge.services.sources.keys import figure_key
from lib.objectstore import ObjectStore, ObjectStoreError

_MEDIA_SUFFIXES = {  # 图片媒体类型后缀映射
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}


# 异步数据库会话工厂类型
Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]


class FigureStoreFailed(RuntimeError):
    """图片写入对象存储失败时抛出的异常。"""


def hashed(content: bytes) -> str:
    """计算图片字节内容摘要。Args: content。"""
    return hashlib.sha256(content).hexdigest()


def _suffix_of(media_type: str) -> str:
    """根据媒体类型解析对象键后缀。Args: media_type。"""
    return _MEDIA_SUFFIXES.get(media_type, ".bin")


def _bbox_of(one: Figure) -> dict[str, int]:
    """将图片版面框转换为坐标字典。Args: one。"""
    if one.bbox is None:
        return {}
    left, top, right, bottom = one.bbox
    return {"x0": left, "y0": top, "x1": right, "y1": bottom}


async def _put_one(
    store: ObjectStore,
    base_id: uuid.UUID,
    document_id: uuid.UUID,
    numbered: tuple[int, Figure],
) -> FigureWrite:
    """上传单张图片并构建待入库元数据。

    Args: store, base_id, document_id, numbered。
    """
    at, one = numbered
    digest = hashed(one.content)
    stored_media = (
        one.media_type
        if is_safe_figure_media_type(one.media_type)
        else "application/octet-stream"
    )
    key = figure_key(base_id, document_id, digest, _suffix_of(stored_media))
    try:
        await store.put_bytes(key, one.content, content_type=stored_media)
    except ObjectStoreError as error:
        raise FigureStoreFailed(f"图存不进对象存储：{error}") from error
    return FigureWrite(
        ordinal=at,
        kind=one.kind,
        page=one.page,
        caption=one.caption[:CAPTION_MAX_LENGTH],
        object_key=key,
        media_type=stored_media,
        byte_size=len(one.content),
        content_hash=digest,
        bbox=_bbox_of(one),
    )


def _deduped(rows: list[FigureWrite]) -> list[FigureWrite]:
    """按内容摘要去重图片元数据并重排序号。Args: rows。"""
    seen: set[str] = set()
    made: list[FigureWrite] = []
    for one in rows:
        if one.content_hash in seen:
            continue
        seen.add(one.content_hash)
        made.append(replace(one, ordinal=len(made)))
    return made


@dataclass(frozen=True)
class PreparedFigures:
    """已上传待落库的图片元数据及引用映射。"""

    rows: list[FigureWrite]
    by_ref: dict[str, str]


async def prepare_figures(
    store: ObjectStore,
    where: tuple[uuid.UUID, uuid.UUID],
    parsed: ParsedDocument,
) -> PreparedFigures:
    """上传解析出的图片并返回待落库元数据。Args: store, where, parsed。"""
    base_id, document_id = where
    if not parsed.figures:
        return PreparedFigures([], {})
    rows: list[FigureWrite] = []
    by_ref: dict[str, str] = {}
    for at, one in enumerate(parsed.figures):
        by_ref[one.ref] = hashed(one.content)
        rows.append(await _put_one(store, base_id, document_id, (at, one)))
    return PreparedFigures(_deduped(rows), by_ref)


async def persist_figures(
    session: AsyncSession,
    where: tuple[uuid.UUID, uuid.UUID],
    prepared: PreparedFigures,
) -> dict[str, uuid.UUID]:
    """在事务内保存文档图片元数据并清理旧记录。

    Args: session, where, prepared。
    """
    base_id, document_id = where
    made = await crud.figure.replace_figures(
        session, base_id, document_id, prepared.rows
    )
    if not prepared.rows:
        return {}
    return {
        ref: made[digest]
        for ref, digest in prepared.by_ref.items()
        if digest in made
    }


async def store_figures(
    sessions: Sessions,
    store: ObjectStore,
    where: tuple[uuid.UUID, uuid.UUID],
    parsed: ParsedDocument,
) -> dict[str, uuid.UUID]:
    """上传图片并在独立事务中保存其元数据。

    Args: sessions, store, where, parsed。
    """
    prepared = await prepare_figures(store, where, parsed)
    async with sessions() as session:
        return await persist_figures(session, where, prepared)


def links_of(
    chunks: Sequence[Chunk],
    chunk_ids: Sequence[uuid.UUID],
    figure_ids: dict[str, uuid.UUID],
) -> list[tuple[uuid.UUID, uuid.UUID, int]]:
    """构建分块与图片之间的去重关联记录。

    Args: chunks, chunk_ids, figure_ids。
    """
    made: list[tuple[uuid.UUID, uuid.UUID, int]] = []
    for chunk, chunk_id in zip(chunks, chunk_ids, strict=True):
        seen: set[uuid.UUID] = set()
        at = 0
        for ref in chunk.figure_refs:
            figure_id = figure_ids.get(ref)
            if figure_id is None or figure_id in seen:
                continue
            seen.add(figure_id)
            made.append((chunk_id, figure_id, at))
            at += 1
    return made
