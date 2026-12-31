"""定义检索策略扩展点的数据契约、协议与融合工具。"""

import uuid
from dataclasses import dataclass, field
from typing import Protocol, runtime_checkable

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.models import KnowledgeBase
from knowledge_server.apps.knowledge.services.parsing import Locator


@dataclass(frozen=True)
class RetrievalRequest:
    """封装单次检索请求参数。"""

    base_id: uuid.UUID
    query: str
    limit: int
    base: KnowledgeBase | None = None


@dataclass(frozen=True)
class Hit:
    """表示单条带出处的召回结果。"""

    chunk_id: uuid.UUID
    document_id: uuid.UUID
    document_title: str
    text: str
    heading_path: str
    locator: Locator
    score: float
    why: str


@dataclass(frozen=True)
class RetrievalResult:
    """封装单次检索返回的结果与元数据。"""

    hits: tuple[Hit, ...]
    strategy: str
    rounds: int = 1
    is_complete: bool = True
    note: str = ""
    answer: str = ""


@dataclass(frozen=True)
class RetrievalUnavailable(Exception):
    """表示当前知识库暂不可检索。"""

    reason: str = ""


@runtime_checkable
class RetrievalStrategy(Protocol):
    """定义检索策略协议。"""

    @property
    def name(self) -> str:
        """返回检索策略名称。"""
        ...

    @property
    def is_llm_backed(self) -> bool:
        """返回该策略是否依赖对话模型。"""
        ...

    @property
    def is_answering(self) -> bool:
        """返回该策略是否直接生成答案。"""
        ...

    async def retrieve(
        self, session: AsyncSession, request: RetrievalRequest
    ) -> RetrievalResult:
        """执行单次检索并返回结果。Args: session, request。"""
        ...


@dataclass(frozen=True)
class Fused:
    """封装多路融合后的候选分块与得分。"""

    chunk_id: uuid.UUID
    score: float
    reasons: tuple[str, ...] = field(default_factory=tuple)


RRF_K = 60  # 名次融合平滑常数


def fused(lanes: dict[str, list[tuple[uuid.UUID, str]]]) -> list[Fused]:
    """将多路有序召回结果合并为单一排序列表。Args: lanes。"""
    scores: dict[uuid.UUID, float] = {}
    reasons: dict[uuid.UUID, list[str]] = {}
    for rows in lanes.values():
        for rank, (chunk_id, why) in enumerate(rows, start=1):
            scores[chunk_id] = scores.get(chunk_id, 0.0) + 1.0 / (RRF_K + rank)
            reasons.setdefault(chunk_id, []).append(why)
    made = [
        Fused(chunk_id=one, score=score, reasons=tuple(reasons[one]))
        for one, score in scores.items()
    ]
    made.sort(key=lambda one: one.score, reverse=True)
    return made
