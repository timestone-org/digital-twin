"""多维物理向量布局（1024/2048）读侧路由与能力面回归测试（BUG-152）。"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import cast
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.services.capability import (
    index_capability_of,
)
from knowledge_server.apps.knowledge.services.indexing import (
    PgVectorIndex,
    VectorDimensionMismatch,
    VectorQuery,
)
from knowledge_server.schema import SchemaFacts, read_schema_facts
from lib.db import Database


async def test_pgvector_search_routes_1024_and_2048_tables() -> None:
    """BUG-152: PgVectorIndex 按查询向量维数路由标准表或 2048 表。"""
    executed_sql: list[str] = []

    class _FakeResult:
        def all(self) -> list[tuple[object, float]]:
            return []

    class _RecordingSession:
        async def execute(
            self, statement: object, _params: object
        ) -> _FakeResult:
            executed_sql.append(str(statement))
            return _FakeResult()

    index = PgVectorIndex(
        dimensions=1024,
        supported_dimensions=frozenset({1024, 2048}),
    )
    session = cast(AsyncSession, _RecordingSession())
    base_id = uuid4()

    await index.search(
        session,
        VectorQuery(
            base_id=base_id,
            vector=[0.1] * 1024,
            limit=5,
            model_tag="m-1024",
            generation_id=uuid4(),
        ),
    )
    await index.search(
        session,
        VectorQuery(
            base_id=base_id,
            vector=[0.1] * 2048,
            limit=5,
            model_tag="m-2048",
            generation_id=uuid4(),
        ),
    )

    assert "kb_generation_embeddings_2048" not in executed_sql[0]
    assert "knowledge.vector" in executed_sql[0]
    assert "kb_generation_embeddings_2048" in executed_sql[1]
    assert "knowledge.halfvec" in executed_sql[1]

    with pytest.raises(VectorDimensionMismatch):
        await index.search(
            session,
            VectorQuery(
                base_id=base_id,
                vector=[0.1] * 768,
                limit=5,
                model_tag="m-768",
            ),
        )


async def test_read_schema_facts_probes_both_standard_and_2048_layouts() -> (
    None
):
    """BUG-152: 启动探测同时记录标准表与 2048 宽表的维数。"""
    table_widths = {
        "kb_chunk_embeddings": 1024,
        "kb_chunk_embeddings_2048": 2048,
    }

    class _FakeRowResult:
        def __init__(self, width: int | None) -> None:
            self._width = width

        def first(self) -> tuple[int] | None:
            return (self._width,) if self._width is not None else None

    class _FakeSession:
        async def execute(
            self, _statement: object, params: dict[str, str]
        ) -> _FakeRowResult:
            return _FakeRowResult(table_widths.get(params["table"]))

    class _FakeDb:
        @asynccontextmanager
        async def session(self) -> AsyncIterator[object]:
            yield _FakeSession()

    facts = SchemaFacts()
    await read_schema_facts(cast(Database, _FakeDb()), facts, dimensions=1024)
    assert facts.vector_dimensions == 1024
    assert facts.supported_dimensions == frozenset({1024, 2048})


def test_index_capability_accepts_any_supported_physical_dimension() -> None:
    """BUG-152: 1024 与 2048 并存时，能力面不误报维数不匹配。"""
    supported = frozenset({1024, 2048})
    assert (
        index_capability_of(1024, 2048, supported_dimensions=supported).reason
        == ""
    )
    assert (
        index_capability_of(1024, 1024, supported_dimensions=supported).reason
        == ""
    )
    mismatch = index_capability_of(1024, 3072, supported_dimensions=supported)
    assert "3072" in mismatch.reason
