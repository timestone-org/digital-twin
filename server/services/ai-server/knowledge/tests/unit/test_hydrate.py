"""验证召回结果补全时的定位还原与跨页展示契约。"""

import json
import uuid
from collections.abc import Sequence
from dataclasses import asdict
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services.parsing import Locator
from knowledge_server.apps.knowledge.services.retrieval.hydrate import hydrated
from knowledge_server.apps.knowledge.services.retrieval.ports import Fused

CHUNK = uuid.UUID("00000000-0000-7000-8000-000000000001")  # 测试用分块标识


class _NoTitles:
    """返回空标题集合的查询替身。"""

    async def execute(self, statement: object) -> SimpleNamespace:
        """返回空标题结果。

        Args: statement。
        """
        del statement
        return SimpleNamespace(all=list[tuple[uuid.UUID, str]])


async def _hydrated_locator(
    monkeypatch: pytest.MonkeyPatch, locator: Locator
) -> Locator:
    """模拟定位信息持久化后还原为命中定位。

    Args: monkeypatch, locator。
    """
    stored = json.loads(json.dumps(asdict(locator)))

    async def chunks(
        session: object, ids: Sequence[uuid.UUID]
    ) -> list[SimpleNamespace]:
        """返回单条测试分块记录。

        Args: session, ids。
        """
        del session, ids
        return [
            SimpleNamespace(
                id=CHUNK,
                document_id=uuid.uuid4(),
                text="正文",
                heading_path="",
                locator_json=stored,
            )
        ]

    monkeypatch.setattr(crud.chunk, "chunks_by_ids", chunks)

    hits = await hydrated(
        cast("AsyncSession", _NoTitles()),
        [Fused(chunk_id=CHUNK, score=1.0, reasons=())],
        limit=1,
    )
    return hits[0].locator


async def test_a_chunk_spanning_pages_keeps_its_last_page(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证跨页分块还原后保留结束页码与范围标签。

    Args: monkeypatch。
    """
    locator = await _hydrated_locator(monkeypatch, Locator(page=4, page_end=6))

    assert locator.page_end == 6
    assert locator.label() == "第 4–6 页"


async def test_a_chunk_on_one_page_leaves_the_last_page_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单页分块还原后结束页码为空并显示单页标签。

    Args: monkeypatch。
    """
    locator = await _hydrated_locator(monkeypatch, Locator(page=4, page_end=4))

    assert locator.page == 4
    assert locator.page_end is None
    assert locator.label() == "第 4 页"
