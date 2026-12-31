"""验证长期记忆仓储的用户隔离、作用域划分、降级补算与向量空间切换契约。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_assistant.apps.chat.models import KnowledgeChunk
from ai_assistant.apps.chat.services.memory.longterm import PgLongTermStore
from ai_assistant.apps.chat.services.memory.ports import Knowledge
from ai_assistant.apps.chat.services.tools.providers.memory import MemoryTools
from integration.conftest import DbStack
from lib import vectors
from lib.auth.edge_headers import HEADER_USER_ID
from llmcore.embedding_snapshot import EmbeddingBatch

ALICE = "11111111-1111-4111-8111-111111111111"  # 测试用户甲 ID
BOB = "22222222-2222-4222-8222-222222222222"  # 测试用户乙 ID


@dataclass
class FakeEmbedder:
    """生成可预测测试向量并支持模拟故障与模型切换的替身。"""

    is_ready: bool = True
    dimensions: int = 3
    is_broken: bool = False
    id: str = "fake"
    model: str | None = "m1"
    sign: float = 1.0
    fail_after_calls: int | None = None
    calls: list[int] = field(default_factory=list[int])

    @property
    def identity(self) -> str:
        """返回当前模型与维度对应的向量空间标识。"""
        return f"space-{self.model}-{self.dimensions}"

    async def embed_batch(self, texts: list[str]) -> EmbeddingBatch:
        """计算并返回带空间标识的嵌入批次。Args: texts。"""
        identity, model = self.identity, self.model or self.id
        return EmbeddingBatch(identity, model, await self.embed(texts))

    async def embed(self, texts: list[str]) -> list[list[float]]:
        """生成测试向量或在故障模式下抛错。Args: texts。"""
        self.calls.append(len(texts))
        over = self.fail_after_calls
        if self.is_broken or (over is not None and len(self.calls) > over):
            raise RuntimeError("端点挂了")
        return [
            [self.sign * one for one in [float(len(text)), 1.0, 0.0]][
                : self.dimensions
            ]
            + [1.0] * max(0, self.dimensions - 3)
            for text in texts
        ]


def _sessions(
    maker: async_sessionmaker[AsyncSession],
) -> object:
    """包装会话生成器为带提交与回滚的上下文工厂。Args: maker。"""

    @asynccontextmanager
    async def one() -> AsyncIterator[AsyncSession]:
        """提供自动提交或异常回滚的异步会话。"""
        async with maker() as session:
            try:
                yield session
            except Exception:
                await session.rollback()
                raise
            else:
                await session.commit()

    return one


def _store(stack: DbStack, embedder: FakeEmbedder) -> PgLongTermStore:
    """构造绑定测试库与模拟嵌入器的长期记忆仓储。Args: stack, embedder。"""
    return PgLongTermStore(
        sessions=_sessions(stack.sessions), embedder=embedder
    )


async def test_one_owner_never_sees_what_another_remembered(
    db_stack: DbStack,
) -> None:
    """验证不同用户写入的记忆互相不可检索。Args: db_stack。"""
    store = _store(db_stack, FakeEmbedder())
    await store.remember(
        Knowledge(scope="user", owner_id=ALICE, title="甲", body="甲的口径")
    )
    await store.remember(
        Knowledge(scope="user", owner_id=BOB, title="乙", body="乙的口径")
    )

    mine = await store.search("口径", "user", ALICE, 10)
    yours = await store.search("口径", "user", BOB, 10)

    assert [one.title for one in mine] == ["甲"]
    assert [one.title for one in yours] == ["乙"]


async def test_a_different_scope_is_a_different_shelf(
    db_stack: DbStack,
) -> None:
    """验证同一用户不同作用域的记忆互相隔离。Args: db_stack。"""
    store = _store(db_stack, FakeEmbedder())
    await store.remember(
        Knowledge(scope="user", owner_id=ALICE, title="偏好", body="我的")
    )
    await store.remember(
        Knowledge(scope="project", owner_id=ALICE, title="口径", body="项目的")
    )

    found = await store.search("的", "user", ALICE, 10)

    assert [one.title for one in found] == ["偏好"]


async def test_a_failed_embedding_still_writes_the_text(
    db_stack: DbStack,
) -> None:
    """验证嵌入失败时记忆文本仍可正常落库。Args: db_stack。"""
    store = _store(db_stack, FakeEmbedder(is_broken=True))

    found = await store.remember(
        Knowledge(scope="user", owner_id=ALICE, title="口径", body="正文")
    )

    assert found


async def test_the_next_search_backfills_what_the_embedder_missed(
    db_stack: DbStack,
) -> None:
    """验证后续检索会补算此前缺失的嵌入向量。Args: db_stack。"""
    broken = FakeEmbedder(is_broken=True)
    await _store(db_stack, broken).remember(
        Knowledge(scope="user", owner_id=ALICE, title="口径", body="正文")
    )

    healthy = FakeEmbedder()
    found = await _store(db_stack, healthy).search("正文", "user", ALICE, 10)

    assert [one.title for one in found] == ["口径"]


async def test_searching_without_an_embedder_comes_back_empty(
    db_stack: DbStack,
) -> None:
    """验证未配置嵌入器时检索返回空且不可排序。Args: db_stack。"""
    await _store(db_stack, FakeEmbedder()).remember(
        Knowledge(scope="user", owner_id=ALICE, title="口径", body="正文")
    )

    blind = PgLongTermStore(
        sessions=_sessions(db_stack.sessions), embedder=None
    )

    assert await blind.search("正文", "user", ALICE, 10) == []
    assert blind.can_rank is False


async def test_a_switched_model_never_ranks_the_old_vectors(
    db_stack: DbStack,
) -> None:
    """验证切换嵌入模型后不会用旧空间向量参与排序。Args: db_stack。"""
    await _store(db_stack, FakeEmbedder(model="m1")).remember(
        Knowledge(scope="user", owner_id=ALICE, title="口径", body="正文")
    )
    switched = FakeEmbedder(model="m2", sign=-1.0)
    store = _store(db_stack, switched)

    found = await store.search("正文", "user", ALICE, 10)

    assert [one.title for one in found] == ["口径"]
    assert found[0].score > 0
    assert switched.calls == [1, 1]


async def test_a_row_that_cannot_be_reembedded_is_not_a_hit(
    db_stack: DbStack,
) -> None:
    """验证重算失败的旧向量不会被当作命中返回。Args: db_stack。"""
    await _store(db_stack, FakeEmbedder(model="m1")).remember(
        Knowledge(scope="user", owner_id=ALICE, title="口径", body="正文")
    )
    other = FakeEmbedder(model="m2", dimensions=4, fail_after_calls=1)

    found = await _store(db_stack, other).search("正文", "user", ALICE, 10)

    assert found == []


async def test_saved_text_without_a_vector_is_reported_as_unsearchable(
    db_stack: DbStack,
) -> None:
    """验证缺少向量时工具返回记录标记为不可检索。Args: db_stack。"""
    tools = MemoryTools(
        store=_store(db_stack, FakeEmbedder(is_broken=True)),
        headers={HEADER_USER_ID: ALICE},
    )
    result = await tools.run(
        "memory.remember", {"title": "口径", "body": "保留文本"}
    )
    assert result["id"]
    assert result["is_searchable"] is False


async def test_saved_batch_keeps_its_space_after_live_catalog_was_switched(
    db_stack: DbStack,
) -> None:
    """验证并发切换模型时已算批次保留原向量空间标识。Args: db_stack。"""

    class Switching(FakeEmbedder):
        """在嵌入计算期间切换模型标识的模拟嵌入器。"""

        async def embed(self, texts: list[str]) -> list[list[float]]:
            """切换模型名后生成测试向量。Args: texts。"""
            self.model = "new-model"
            return await super().embed(texts)

    embedder = Switching(model="old-model")
    original = embedder.identity
    stored = await _store(db_stack, embedder).remember(
        Knowledge(
            scope="user", owner_id=ALICE, title="切换", body="原模型的正文"
        )
    )
    assert not stored.is_searchable
    async with db_stack.sessions() as session:
        row = await session.get(KnowledgeChunk, uuid.UUID(stored.id))
        assert row is not None
        assert row.embedding_model == "old-model"
        assert row.embedding_space_id == original


@pytest.mark.parametrize(
    "is_old_writer", [False, True], ids=["legacy", "updated-by-old-writer"]
)
async def test_uncertified_vectors_are_excluded_until_backfill_finishes(
    db_stack: DbStack, is_old_writer: bool
) -> None:
    """验证未认证旧向量在补算完成前被排除。Args: db_stack, is_old_writer。"""
    good = FakeEmbedder()
    stored = await _store(db_stack, good).remember(
        Knowledge(scope="user", owner_id=ALICE, title="旧模型", body="正文")
    )
    async with _sessions(db_stack.sessions)() as session:
        row = await session.get(KnowledgeChunk, uuid.UUID(stored.id))
        assert row is not None
        if is_old_writer:
            row.embedding = vectors.encode([0.0, 1.0, 0.0])
        else:
            row.embedding_space_id = None
            row.embedding_checksum = None
    partial = await _store(
        db_stack, FakeEmbedder(fail_after_calls=1)
    ).search_report("正文", "user", ALICE, 10)
    assert not partial.is_complete
    assert partial.hits == []
    assert partial.note
    rebuilt = await _store(db_stack, good).search_report(
        "正文", "user", ALICE, 10
    )
    assert rebuilt.is_complete
    assert [item.id for item in rebuilt.hits] == [stored.id]
