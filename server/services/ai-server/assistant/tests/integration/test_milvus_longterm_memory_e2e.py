"""验证助手长期记忆 Milvus 写入、隔离检索、历史迁移与跨维度切换链路。"""

from __future__ import annotations

import hashlib
from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from unit.milvus_fakes import open_milvus_test_pair

from ai_assistant.apps.chat.models import KnowledgeChunk
from ai_assistant.apps.chat.models.base import Base
from ai_assistant.apps.chat.services.memory import (
    Knowledge,
    MilvusLongTermStore,
    assistant_memory_collection,
)
from lib import vectors
from lib.utils.ids import uuid7
from llmcore.embedding_snapshot import EmbeddingBatch

USER_ALPHA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"  # 测试用户甲标识
USER_BETA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"  # 测试用户乙标识


@dataclass
class _E2eEmbedder:
    """支持多维向量空间切换的端到端测试嵌入器。"""

    is_ready: bool = True
    id: str = "e2e-fake"
    model: str = "e2e-v1"
    dimensions: int = 8
    calls: list[int] = field(default_factory=list[int])

    @property
    def identity(self) -> str:
        """返回当前模型与维度对应的向量空间标识。"""
        return f"e2e-{self.model}-{self.dimensions}"

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """生成按主题区分方向的多维测试向量列表。Args: texts。"""
        self.calls.append(len(texts))
        produced: list[list[float]] = []
        for text in texts:
            if "锅炉" in text:
                head = [1.0, 0.0, 0.0, 0.0]
            elif "冷机" in text:
                head = [0.0, 1.0, 0.0, 0.0]
            else:
                head = [0.0, 0.0, 1.0, 0.0]
            produced.append(head + [0.0] * (self.dimensions - 4))
        return produced

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """计算并返回附带空间标识的多维测试向量批次。Args: texts。"""
        return EmbeddingBatch(
            self.identity, self.model, await self.embed(texts)
        )


@asynccontextmanager
async def _relational_sessions() -> (
    AsyncGenerator[tuple[AsyncEngine, async_sessionmaker[AsyncSession], object]]
):
    """创建隔离的内存关系库引擎与自动提交会话工厂。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    tables = [
        table
        for table in Base.metadata.sorted_tables
        if table.name == KnowledgeChunk.__tablename__
    ]
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: Base.metadata.create_all(
                bind=sync_conn.execution_options(
                    schema_translate_map={"assistant": None}
                ),
                tables=tables,
            )
        )
    maker = async_sessionmaker(
        engine.execution_options(schema_translate_map={"assistant": None}),
        expire_on_commit=False,
    )

    @asynccontextmanager
    async def opened() -> AsyncGenerator[AsyncSession]:
        """产出自动提交或异常回滚的异步会话。"""
        async with maker() as session:
            try:
                yield session
            except Exception:
                await session.rollback()
                raise
            else:
                await session.commit()

    try:
        yield engine, maker, opened
    finally:
        await engine.dispose()


async def test_assistant_milvus_longterm_memory_full_e2e() -> None:
    """验证写入隔离、历史 bytea 零模型迁移与跨维度模型切换重算全链路。"""
    async with (
        open_milvus_test_pair(db_prefix="dt_asst_e2e") as (
            client,
            fresh_reader,
            _is_live,
        ),
        _relational_sessions() as (_, maker, sessions),
    ):
        embedder_8 = _E2eEmbedder(model="e2e-v1", dimensions=8)
        store_8 = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=embedder_8,  # pyright: ignore[reportArgumentType]
        )

        saved_boiler = await store_8.remember(
            Knowledge(
                scope="user",
                owner_id=USER_ALPHA,
                title="锅炉出水温度口径",
                body="冬季锅炉出水设定 55 摄氏度",
            )
        )
        saved_other = await store_8.remember(
            Knowledge(
                scope="user",
                owner_id=USER_BETA,
                title="锅炉检修记录",
                body="乙用户的锅炉记录",
            )
        )
        assert saved_boiler.is_searchable is True
        assert saved_other.is_searchable is True

        legacy_vec = [0.0, 1.0] + [0.0] * 6
        encoded = vectors.encode(legacy_vec)
        legacy_id = uuid7()
        async with maker() as session:
            session.add(
                KnowledgeChunk(
                    id=legacy_id,
                    scope="user",
                    owner_id=USER_ALPHA,
                    title="冷机运行口径",
                    body="历史 bytea 冷机记忆",
                    embedding=encoded,
                    embedding_space_id=embedder_8.identity,
                    embedding_model=embedder_8.model,
                    dimensions=8,
                    embedding_checksum=hashlib.sha256(encoded).hexdigest(),
                )
            )
            await session.commit()

        embedder_8.calls.clear()
        chiller_report = await store_8.search_report(
            "冷机", "user", USER_ALPHA, 5
        )
        assert chiller_report.is_complete is True
        assert [hit.id for hit in chiller_report.hits] == [str(legacy_id)]
        assert embedder_8.calls == [1]

        async with maker() as verify_session:
            migrated = await verify_session.get(KnowledgeChunk, legacy_id)
            assert migrated is not None
            assert migrated.embedding is None

        boiler_report = await store_8.search_report(
            "锅炉", "user", USER_ALPHA, 5
        )
        assert boiler_report.is_complete is True
        assert [hit.id for hit in boiler_report.hits] == [saved_boiler.id]

        fresh_store_8 = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=fresh_reader,
            embedder=embedder_8,  # pyright: ignore[reportArgumentType]
        )
        fresh_boiler_report = await fresh_store_8.search_report(
            "锅炉", "user", USER_ALPHA, 5
        )
        assert fresh_boiler_report.is_complete is True
        assert [hit.id for hit in fresh_boiler_report.hits] == [saved_boiler.id]

        embedder_16 = _E2eEmbedder(model="e2e-v2", dimensions=16)
        store_16 = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=embedder_16,  # pyright: ignore[reportArgumentType]
        )
        reindexed_report = await store_16.search_report(
            "锅炉", "user", USER_ALPHA, 5
        )
        assert reindexed_report.is_complete is True
        assert [hit.id for hit in reindexed_report.hits] == [saved_boiler.id]
        assert await client.has_collection(assistant_memory_collection(16))
        assert embedder_16.calls == [1, 2]

        fresh_store_16 = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=fresh_reader,
            embedder=embedder_16,  # pyright: ignore[reportArgumentType]
        )
        fresh_report_16 = await fresh_store_16.search_report(
            "锅炉", "user", USER_ALPHA, 5
        )
        assert fresh_report_16.is_complete is True
        assert [hit.id for hit in fresh_report_16.hits] == [saved_boiler.id]
