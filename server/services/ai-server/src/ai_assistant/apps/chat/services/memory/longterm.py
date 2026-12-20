"""提供基于 PostgreSQL 的长期记忆存储与相似度检索能力。"""

import hashlib
import time
from collections.abc import Callable, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.models import KnowledgeChunk
from ai_assistant.apps.chat.models.knowledge import EMBEDDING_MODEL_MAX_LENGTH
from ai_assistant.apps.chat.services.memory.ports import (
    Hit,
    Knowledge,
    Remembered,
    Scope,
    SearchReport,
)
from ai_assistant.llm import EmbeddingAdapter
from lib import vectors
from lib.logging import get_logger
from llmcore.embedding_snapshot import EmbeddingBatch
from llmcore.ports import SnapshotEmbeddingAdapter

_logger = get_logger("assistant.memory")

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]

MAX_BACKFILL = 20  # 单次检索最大向量补算条数
MAX_SCANNED = 2000  # 单次检索最大候选扫描条数


def _model_label(model: str) -> str:
    """生成可落库的嵌入模型标识。Args: model。"""
    if len(model) <= EMBEDDING_MODEL_MAX_LENGTH:
        return model
    return "sha256:" + hashlib.sha256(model.encode()).hexdigest()


def _assign(
    row: KnowledgeChunk, batch: EmbeddingBatch, vector: list[float]
) -> None:
    """将嵌入向量及其元信息写入记忆记录。Args: row, batch, vector。"""
    encoded = vectors.encode(vector)
    row.embedding = encoded
    row.embedding_space_id = batch.identity
    row.embedding_checksum = hashlib.sha256(encoded).hexdigest()
    row.embedding_model = _model_label(batch.model)
    row.dimensions = len(vector)


def _holds(row: KnowledgeChunk, batch: EmbeddingBatch) -> bool:
    """判断记录中的向量与指定嵌入批次是否一致且完整。Args: row, batch。"""
    return (
        row.embedding is not None
        and row.embedding_space_id == batch.identity
        and row.embedding_model == _model_label(batch.model)
        and row.dimensions == len(batch.vectors[0])
        and row.embedding_checksum == hashlib.sha256(row.embedding).hexdigest()
    )


@dataclass(frozen=True)
class PgLongTermStore:
    """基于 PostgreSQL 存储与检索长期记忆的实现。"""

    sessions: SessionFactory
    embedder: EmbeddingAdapter | None = None

    @property
    def can_rank(self) -> bool:
        """判断当前是否具备向量排序检索能力。"""
        return (
            isinstance(self.embedder, SnapshotEmbeddingAdapter)
            and self.embedder.is_ready
        )

    async def remember(self, item: Knowledge) -> Remembered:
        """保存一条长期记忆并返回保存结果。

        Args: item。
        """
        batch = await self._embed_many([f"{item.title}\n{item.body}"])
        row = KnowledgeChunk(
            scope=item.scope,
            owner_id=item.owner_id,
            title=item.title,
            body=item.body,
        )
        if batch is not None:
            _assign(row, batch, batch.vectors[0])
        async with self.sessions() as session:
            session.add(row)
            await session.flush()
            identifier = str(row.id)
        return Remembered(
            id=identifier,
            is_searchable=batch is not None and self._is_current(batch),
        )

    async def search(
        self, query: str, scope: Scope, owner_id: str, limit: int
    ) -> list[Hit]:
        """按相似度检索当前归属范围的长期记忆。

        Args: query, scope, owner_id, limit。
        """
        return (await self.search_report(query, scope, owner_id, limit)).hits

    async def search_report(
        self, query: str, scope: Scope, owner_id: str, limit: int
    ) -> SearchReport:
        """检索长期记忆并返回命中结果与完整性说明。

        Args: query, scope, owner_id, limit。
        """
        started = time.monotonic()
        batch = await self._embed_many([query])
        if batch is None:
            return SearchReport([], False, "嵌入不可用，本次记忆检索未完成。")
        rows = await self._rows_of(scope, owner_id)
        scanned = rows[:MAX_SCANNED]
        pending = [row for row in scanned if not _holds(row, batch)]
        await self._backfill(pending[:MAX_BACKFILL], batch)
        if not self._is_current(batch):
            return SearchReport(
                [], False, "本次检索期间向量空间已切换，请重新查询。"
            )
        comparable = [row for row in scanned if _holds(row, batch)]
        hits = _ranked(comparable, batch.vectors[0], limit)
        complete = len(comparable) == len(rows)
        _logger.info(
            "memory_search",
            "一次长期记忆检索",
            scope=scope,
            scanned=len(scanned),
            hits=len(hits),
            elapsed_ms=round((time.monotonic() - started) * 1000),
        )
        return SearchReport(
            hits,
            complete,
            "" if complete else "记忆扫描或补算未完成，仅返回已核验的匹配。",
        )

    async def _rows_of(
        self, scope: Scope, owner_id: str
    ) -> list[KnowledgeChunk]:
        """查询指定归属范围下的候选记忆记录。Args: scope, owner_id。"""
        async with self.sessions() as session:
            found = await session.execute(
                select(KnowledgeChunk)
                .where(KnowledgeChunk.scope == scope)
                .where(KnowledgeChunk.owner_id == owner_id)
                .order_by(
                    KnowledgeChunk.created_at.desc(), KnowledgeChunk.id.desc()
                )
                .limit(MAX_SCANNED + 1)
            )
            return list(found.scalars().all())

    async def _backfill(
        self, rows: Sequence[KnowledgeChunk], space: EmbeddingBatch
    ) -> None:
        """补齐缺失或已失效的记忆向量信息。Args: rows, space。"""
        if not rows:
            return
        batch = await self._embed_many(
            [f"{row.title}\n{row.body}" for row in rows]
        )
        if batch is None or batch.identity != space.identity:
            return
        async with self.sessions() as session:
            for row, vector in zip(rows, batch.vectors, strict=True):
                stored = await session.get(
                    KnowledgeChunk, row.id, with_for_update=True
                )
                if stored is None:
                    continue
                if (
                    stored.embedding_checksum != row.embedding_checksum
                    or stored.embedding != row.embedding
                ):
                    continue
                _assign(stored, batch, vector)
                _assign(row, batch, vector)

    def _is_current(self, batch: EmbeddingBatch) -> bool:
        """判断给定嵌入批次是否仍属于当前向量空间。Args: batch。"""
        return (
            isinstance(self.embedder, SnapshotEmbeddingAdapter)
            and self.embedder.identity == batch.identity
        )

    async def _embed_many(self, texts: Sequence[str]) -> EmbeddingBatch | None:
        """批量计算文本对应的嵌入向量。Args: texts。"""
        if not isinstance(self.embedder, SnapshotEmbeddingAdapter):
            return None
        try:
            return await self.embedder.embed_batch(texts)
        except Exception as error:
            _logger.warning(
                "memory_embed_failed",
                "本批嵌入未完成",
                reason=type(error).__name__,
                count=len(texts),
            )
            return None


def _ranked(
    rows: Sequence[KnowledgeChunk],
    asked: Sequence[float],
    limit: int,
) -> list[Hit]:
    """按向量相似度排序并返回前若干条命中结果。

    Args: rows, asked, limit。
    """
    scored: list[tuple[float, KnowledgeChunk]] = []
    for row in rows:
        if row.embedding is None:
            continue
        score = vectors.cosine(asked, vectors.decode(row.embedding))
        if score > 0:
            scored.append((score, row))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [
        Hit(
            id=str(row.id),
            title=row.title,
            body=row.body,
            score=score,
            has_vector=True,
        )
        for score, row in scored[:limit]
    ]
