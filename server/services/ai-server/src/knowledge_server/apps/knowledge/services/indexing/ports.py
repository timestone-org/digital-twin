"""定义知识库向量与关键词索引的协议及通用数据结构。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True)
class Scored:
    """单条检索召回结果及其评分说明。"""

    chunk_id: uuid.UUID
    score: float
    why: str


@dataclass(frozen=True)
class VectorRows:
    """待写入索引的一批分块向量数据。"""

    base_id: uuid.UUID
    model: str
    dimensions: int
    rows: tuple[tuple[uuid.UUID, list[float]], ...]


@dataclass(frozen=True)
class VectorQuery:
    """单次向量检索请求参数。"""

    base_id: uuid.UUID
    vector: list[float]
    limit: int
    model_tag: str
    generation_id: uuid.UUID | None = None


@dataclass(frozen=True)
class KeywordQuery:
    """单次关键词检索请求参数。"""

    base_id: uuid.UUID
    text: str
    limit: int


@runtime_checkable
class VectorIndex(Protocol):
    """向量索引协议。"""

    @property
    def name(self) -> str:
        """返回索引在注册表中的标识名称。"""
        ...

    async def upsert(self, session: AsyncSession, rows: VectorRows) -> None:
        """写入或覆盖一批分块向量。Args: session, rows。"""
        ...

    async def search(
        self, session: AsyncSession, query: VectorQuery
    ) -> list[Scored]:
        """按向量相似度检索分块。Args: session, query。"""
        ...


@runtime_checkable
class KeywordIndex(Protocol):
    """关键词索引协议。"""

    @property
    def name(self) -> str:
        """返回索引在注册表中的标识名称。"""
        ...

    async def search(
        self, session: AsyncSession, query: KeywordQuery
    ) -> list[Scored]:
        """按关键词相关性检索分块。Args: session, query。"""
        ...


def ranked(rows: Sequence[Scored], limit: int) -> list[Scored]:
    """按分数降序截断并剔除非正分召回结果。Args: rows, limit。"""
    hit = [one for one in rows if one.score > 0.0]
    hit.sort(key=lambda one: one.score, reverse=True)
    return hit[:limit]
