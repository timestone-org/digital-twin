"""管理回合内的引用角标账本，并将答案引用解析为可展示和落库的引用依据。"""

import uuid
from collections.abc import Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field, replace
from typing import Any, cast

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.schemas import ChatCitationOut
from knowledge_server.apps.chat.services.markers import marker_of
from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services import HitOut

# 创建数据库会话的工厂类型
Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]

CARRIED_KEY = "ledger"  # 待续步骤中保存角标账本的字段名


@dataclass(frozen=True)
class CitedFigure:
    """表示引用依据中附带的图片元数据。"""

    id: uuid.UUID
    caption: str
    page: int | None


@dataclass(frozen=True)
class Cited:
    """表示一条可展示的引用召回记录。"""

    marker: str
    chunk_id: uuid.UUID
    document_id: uuid.UUID
    document_title: str
    base_name: str
    heading_path: str
    # 供界面展示的位置文本
    where: str
    page: int | None
    page_end: int | None
    text: str
    # 正文关联的图片元数据列表
    figures: tuple[CitedFigure, ...] = ()


@dataclass
class Ledger:
    """记录单个回合内已发出的引用角标及其对应依据。"""

    issued: list[Cited] = field(default_factory=list[Cited])

    def mark(self, hit: HitOut, base_name: str, text: str) -> str:
        """为召回结果分配或复用引用角标。

        Args: hit, base_name, text。
        """
        return self.issue(
            Cited(
                marker="",
                chunk_id=hit.chunk_id,
                document_id=hit.document_id,
                document_title=hit.document_title,
                base_name=base_name,
                heading_path=hit.heading_path,
                where=hit.locator.label,
                page=hit.locator.page,
                page_end=hit.locator.page_end,
                text=text,
            )
        )

    def issue(self, evidence: Cited) -> str:
        """为引用依据分配或复用唯一角标。Args: evidence。"""
        for one in self.issued:
            if one.chunk_id == evidence.chunk_id:
                return one.marker
        marker = marker_of(len(self.issued) + 1)
        self.issued.append(replace(evidence, marker=marker))
        return marker

    def seed(self, carried: Sequence[Cited]) -> None:
        """在续跑回合中接续先前已发出的连续角标。

        Args: carried。
        """
        for one in carried:
            if one.marker != marker_of(len(self.issued) + 1):
                return
            self.issued.append(one)

    def resolve(self, numbers: list[int]) -> list[Cited]:
        """将答案中的角标序号解析为对应的引用依据列表。

        Args: numbers。
        """
        return [
            self.issued[one - 1]
            for one in numbers
            if 1 <= one <= len(self.issued)
        ]


def carried_of(stored: Mapping[str, Any] | None) -> list[Cited]:
    """从待续步骤入参中还原已发出的角标账本。

    Args: stored。
    """
    rows = stored.get(CARRIED_KEY) if stored is not None else None
    if not isinstance(rows, list):
        return []
    try:
        parsed = [
            ChatCitationOut.model_validate(one) for one in cast(list[Any], rows)
        ]
    except ValidationError:
        return []
    return [
        Cited(
            marker=one.marker,
            chunk_id=one.chunk_id,
            document_id=one.document_id,
            document_title=one.document_title,
            base_name=one.base_name,
            heading_path=one.heading_path,
            where=one.where,
            page=one.page,
            page_end=one.page_end,
            text=one.text,
        )
        for one in parsed
    ]


@dataclass(frozen=True)
class CitationsFound:
    """表示本回合答案实际引用的依据事件。"""

    items: tuple[Cited, ...]


async def with_figures(sessions: Sessions, items: list[Cited]) -> list[Cited]:
    """为被引用的依据补充关联图片元数据。

    Args: sessions, items。
    """
    if not items:
        return items
    async with sessions() as session:
        found = await crud.figure.figures_of_chunks(
            session, [one.chunk_id for one in items]
        )
    return [
        replace(
            one,
            figures=tuple(
                CitedFigure(id=fig.id, caption=fig.caption, page=fig.page)
                for fig in found.get(one.chunk_id, [])
            ),
        )
        for one in items
    ]


def as_json(items: Sequence[Cited]) -> list[dict[str, Any]]:
    """将引用依据序列化为对外事件与存储共用的字典列表。

    Args: items。
    """
    return [
        {
            "marker": one.marker,
            "chunk_id": str(one.chunk_id),
            "document_id": str(one.document_id),
            "document_title": one.document_title,
            "base_name": one.base_name,
            "heading_path": one.heading_path,
            "where": one.where,
            "page": one.page,
            "page_end": one.page_end,
            "text": one.text,
            "figures": [
                {"id": str(fig.id), "caption": fig.caption, "page": fig.page}
                for fig in one.figures
            ],
        }
        for one in items
    ]
