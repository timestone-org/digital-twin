"""验证多维向量索引检索路由、模式探测与能力判定契约。"""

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
    """验证向量检索按维度选择对应索引并对不支持维度报错。"""
    executed_sql: list[str] = []

    class _FakeResult:
        """返回空结果的查询替身。"""

        def all(self) -> list[tuple[object, float]]:
            """返回空行列表。"""
            return []

    class _RecordingSession:
        """记录执行语句的异步会话替身。"""

        def __init__(self) -> None:
            """初始化会话上下文映射。"""
            self.info: dict[object, object] = {}

        async def execute(
            self, statement: object, _params: object
        ) -> _FakeResult:
            """记录语句文本并返回空结果。Args: statement, _params。"""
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
    """验证模式探测同时识别标准与宽向量维度。"""
    table_widths = {
        "kb_chunk_embeddings": 1024,
        "kb_chunk_embeddings_2048": 2048,
    }

    class _FakeRowResult:
        """返回固定首行的查询结果替身。"""

        def __init__(self, width: int | None) -> None:
            """初始化待返回的维度值。Args: width。"""
            self._width = width

        def first(self) -> tuple[int] | None:
            """返回单列维度元组或空值。"""
            return (self._width,) if self._width is not None else None

    class _FakeSession:
        """按表名返回预设维度的异步会话替身。"""

        async def execute(
            self, _statement: object, params: dict[str, str]
        ) -> _FakeRowResult:
            """按参数返回对应表维度。Args: _statement, params。"""
            return _FakeRowResult(table_widths.get(params["table"]))

    class _FakeDb:
        """提供模拟会话上下文的数据库替身。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[object]:
            """产出模拟异步会话。"""
            yield _FakeSession()

    facts = SchemaFacts()
    await read_schema_facts(cast(Database, _FakeDb()), facts, dimensions=1024)
    assert facts.vector_dimensions == 1024
    assert facts.supported_dimensions == frozenset({1024, 2048})


def test_index_capability_accepts_any_supported_physical_dimension() -> None:
    """验证能力判定接受全部受支持的向量维度。"""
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
