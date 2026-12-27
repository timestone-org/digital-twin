"""验证向量与关键词两路索引在数据库侧的读写与隔离契约。"""

import uuid

import pytest
from integration.test_reembedding_worker import (
    LocalEmbedder,
    Sessions,
    corpus,
    local_space,
    start_job,
    unchanged,
)
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud import ingest_vectors, reembedding
from knowledge_server.apps.knowledge.crud.ingest_vectors import VectorTarget
from knowledge_server.apps.knowledge.models import KnowledgeBase
from knowledge_server.apps.knowledge.services.chunking import Chunk
from knowledge_server.apps.knowledge.services.indexing import (
    KeywordQuery,
    PgVectorIndex,
    TrgmKeywordIndex,
    VectorDimensionMismatch,
    VectorQuery,
)
from knowledge_server.apps.knowledge.services.parsing import Locator
from knowledge_server.apps.knowledge.services.reembedding_worker import (
    ReembeddingSteps,
)
from knowledge_server.apps.knowledge.services.sources import UPLOAD_KIND

pytestmark = pytest.mark.requires_postgres


def _vector(dimensions: int, *head: float) -> list[float]:
    """一条宽度正好的假向量：前几格给定，其余补 0。

    Args: dimensions, head。
    """
    return (list(head) + [0.0] * dimensions)[:dimensions]


async def _seed_vectors(
    session: AsyncSession,
    *,
    base_id: uuid.UUID,
    document_id: uuid.UUID,
    vectors: list[list[float]],
    model: str = "fake",
) -> None:
    """经由摄取暂存与发布通道写入测试文档分块向量。

    Args: session, base_id, document_id, vectors, model。
    """
    attempt = uuid.uuid4()
    await ingest_vectors.stage(session, document_id, attempt, 0, vectors)
    await ingest_vectors.write_staged_vectors(
        session,
        base_id,
        document_id,
        attempt,
        VectorTarget(generation=None, tag=model, dimensions=len(vectors[0])),
    )


async def _seeded_document(
    session: AsyncSession, base_id: uuid.UUID
) -> uuid.UUID:
    """给这个库落一路来源与一份文档，回文档 id。

    Args: session, base_id。
    """
    source = await crud.source.insert_source(
        session, base_id, UPLOAD_KIND, "上传", {}
    )
    document_id = uuid.uuid4()
    await crud.document.insert_document(
        session,
        crud.document.DocumentWrite(
            document_id=document_id,
            base_id=base_id,
            source_id=source.id,
            external_ref="a.md",
            title="a.md",
            media_type="",
            object_key="k",
            byte_size=1,
            content_hash="c" * 64,
        ),
    )
    return document_id


async def _base_with_chunks(
    session: AsyncSession, texts: list[str]
) -> tuple[uuid.UUID, uuid.UUID, list[uuid.UUID]]:
    """建一个库、一份文档并落下这几块，回库 id、文档 id 与块 id。

    Args: session, texts。
    """
    base = await crud.knowledge_base.insert_base(
        session,
        crud.knowledge_base.BaseWrite(
            name="库",
            description="",
            owner_id="t",
            embedding_model=None,
            dimensions=None,
            retrieval_strategy="hybrid",
        ),
    )
    document_id = await _seeded_document(session, base.id)
    chunk_ids = await crud.chunk.replace_chunks(
        session,
        base.id,
        document_id,
        [
            Chunk(
                ordinal=index,
                text=one,
                heading_path="",
                locator=Locator(),
                token_count=len(one),
            )
            for index, one in enumerate(texts)
        ],
    )
    return (base.id, document_id, chunk_ids)


@pytest.mark.parametrize(
    "is_wide", [False, True], ids=["vector", "halfvec-2048"]
)
async def test_a_written_vector_comes_back_first(
    db_sessions: object, db_dimensions: int, is_wide: bool
) -> None:
    """验证写入的向量能被自身查询召回并排在首位。

    Args: db_sessions, db_dimensions, is_wide。
    """
    db_dimensions = 2048 if is_wide else db_dimensions
    index = PgVectorIndex(dimensions=db_dimensions)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, document_id, chunk_ids = await _base_with_chunks(
            session, ["甲", "乙"]
        )
        near = _vector(db_dimensions, 1.0, 0.2)
        far = _vector(db_dimensions, 0.0, 1.0)
        await _seed_vectors(
            session,
            base_id=base_id,
            document_id=document_id,
            vectors=[near, far],
        )
        found = await index.search(
            session,
            VectorQuery(
                model_tag="fake", base_id=base_id, vector=near, limit=5
            ),
        )
    assert found[0].chunk_id == chunk_ids[0]
    assert "向量近邻" in found[0].why


async def test_writing_the_same_chunk_twice_keeps_one_row(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证重复写入同一文档块向量时仅保留一条记录。

    Args: db_sessions, db_dimensions。
    """
    index = PgVectorIndex(dimensions=db_dimensions)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, document_id, _chunk_ids = await _base_with_chunks(
            session, ["甲"]
        )
        for head in (1.0, 0.5):
            await _seed_vectors(
                session,
                base_id=base_id,
                document_id=document_id,
                vectors=[_vector(db_dimensions, head)],
            )
        found = await index.search(
            session,
            VectorQuery(
                model_tag="fake",
                base_id=base_id,
                vector=_vector(db_dimensions, 1.0),
                limit=10,
            ),
        )
    assert len(found) == 1


async def test_vectors_never_leak_across_bases(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证向量检索严格按知识库隔离且不跨库召回。

    Args: db_sessions, db_dimensions。
    """
    index = PgVectorIndex(dimensions=db_dimensions)
    probe = _vector(db_dimensions, 1.0)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        mine, mine_doc, my_chunks = await _base_with_chunks(session, ["甲"])
        other, other_doc, _other_chunks = await _base_with_chunks(
            session, ["甲"]
        )
        for base_id, document_id in ((mine, mine_doc), (other, other_doc)):
            await _seed_vectors(
                session,
                base_id=base_id,
                document_id=document_id,
                vectors=[probe],
            )
        found = await index.search(
            session,
            VectorQuery(model_tag="fake", base_id=mine, vector=probe, limit=10),
        )
    assert [one.chunk_id for one in found] == [my_chunks[0]]


async def test_a_wrong_width_is_refused_by_name(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证查询错误维数向量时拒绝并提示配置项名称。

    Args: db_sessions, db_dimensions。
    """
    index = PgVectorIndex(dimensions=db_dimensions)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, _document_id, _chunk_ids = await _base_with_chunks(
            session, ["甲"]
        )
        with pytest.raises(
            VectorDimensionMismatch, match="KNOWLEDGE_EMBEDDING_DIMENSIONS"
        ):
            await index.search(
                session,
                VectorQuery(
                    base_id=base_id,
                    vector=_vector(db_dimensions - 1, 1.0),
                    limit=5,
                    model_tag="fake",
                ),
            )


async def test_deleting_a_chunk_takes_its_vector_with_it(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证删除文档块时其关联向量同步失效。

    Args: db_sessions, db_dimensions。
    """
    index = PgVectorIndex(dimensions=db_dimensions)
    probe = _vector(db_dimensions, 1.0)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, document_id, _chunk_ids = await _base_with_chunks(
            session, ["甲"]
        )
        await _seed_vectors(
            session,
            base_id=base_id,
            document_id=document_id,
            vectors=[probe],
        )
        await crud.chunk.replace_chunks(session, base_id, document_id, [])
        found = await index.search(
            session,
            VectorQuery(
                model_tag="fake", base_id=base_id, vector=probe, limit=5
            ),
        )
    assert found == []


async def test_trgm_ranks_by_similarity(db_sessions: object) -> None:
    """验证中文关键词检索按字面相似度排序。Args: db_sessions。"""
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, _document_id, _chunk_ids = await _base_with_chunks(
            session, ["出口温度不得高于 65 ℃", "润滑油每 500 小时换一次"]
        )
        found = await TrgmKeywordIndex().search(
            session, KeywordQuery(base_id=base_id, text="出口温度", limit=5)
        )
    assert found
    assert found[0].score > 0
    assert "字面相似" in found[0].why


@pytest.mark.parametrize(
    ("query", "literal", "other"),
    [
        ("出口温度", "出口温度", "回风温度"),
        ("k1_tmt", "K1_TMT", "K1ATMT"),
        ("80%!", "80%!", "802!"),
    ],
)
async def test_literal_in_a_long_chunk_survives_keyword_retrieval(
    db_sessions: Sessions, query: str, literal: str, other: str
) -> None:
    """验证长文档块中的字面量可被关键词检索命中。

    Args: db_sessions, query, literal, other。
    """
    context = "。".join(f"第{i}项记录对应传感器读数" for i in range(60))
    async with db_sessions() as session:
        base, _, ids = await _base_with_chunks(
            session, [context + other, context + literal + "需要复核"]
        )
        await _base_with_chunks(session, [context + literal])
        found = await TrgmKeywordIndex().search(
            session, KeywordQuery(base, query, 5)
        )
    assert [item.chunk_id for item in found] == [ids[1]]


async def test_an_empty_query_matches_nothing(db_sessions: object) -> None:
    """验证空白关键词检索不返回任何结果。Args: db_sessions。"""
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, _document_id, _chunk_ids = await _base_with_chunks(
            session, ["甲", "乙"]
        )
        assert (
            await TrgmKeywordIndex().search(
                session, KeywordQuery(base_id=base_id, text="   ", limit=5)
            )
            == []
        )


async def test_keywords_never_leak_across_bases(db_sessions: object) -> None:
    """验证关键词检索严格按知识库隔离且不跨库召回。Args: db_sessions。"""
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        mine, _document_id, _chunks = await _base_with_chunks(
            session, ["出口温度"]
        )
        await _base_with_chunks(session, ["出口温度"])
        found = await TrgmKeywordIndex().search(
            session, KeywordQuery(base_id=mine, text="出口温度", limit=10)
        )
    assert len(found) == 1


async def test_multi_token_keyword_query_matches_long_chinese_chunks(
    db_sessions: Sessions,
) -> None:
    """验证多词关键词检索命中长中文文档块。Args: db_sessions。"""
    padding = "。".join(f"第{i}段常规能耗统计说明内容" for i in range(40))
    async with db_sessions() as session:
        base, _, ids = await _base_with_chunks(
            session,
            [
                padding + "本月制冷系统开启两台离心机，运行平稳。",
                padding
                + "2026年5月万支综合能耗2.80千克标煤，"
                + "磁悬浮制冷机组COP可达6.5。",
            ],
        )
        found = await TrgmKeywordIndex().search(
            session,
            KeywordQuery(base_id=base, text="2026年5月 综合能耗", limit=5),
        )
        cop = await TrgmKeywordIndex().search(
            session,
            KeywordQuery(base_id=base, text="磁悬浮 制冷机组 COP", limit=5),
        )
    assert [item.chunk_id for item in found] == [ids[1]]
    assert [item.chunk_id for item in cop] == [ids[1]]


async def test_multi_token_keyword_query_uses_document_title_with_body_hit(
    db_sessions: Sessions,
) -> None:
    """验证多词关键词检索可结合文档标题与正文命中。Args: db_sessions。"""
    async with db_sessions() as session:
        base = await crud.knowledge_base.insert_base(
            session,
            crud.knowledge_base.BaseWrite(
                name="报告库",
                description="",
                owner_id="t",
                embedding_model=None,
                dimensions=None,
                retrieval_strategy="hybrid",
            ),
        )
        source = await crud.source.insert_source(
            session, base.id, UPLOAD_KIND, "上传", {}
        )
        doc_id = uuid.uuid4()
        await crud.document.insert_document(
            session,
            crud.document.DocumentWrite(
                document_id=doc_id,
                base_id=base.id,
                source_id=source.id,
                external_ref="may.docx",
                title="2026年5月能耗分析报告.docx",
                media_type="",
                object_key="k-may",
                byte_size=1,
                content_hash="m" * 64,
            ),
        )
        chunks = await crud.chunk.replace_chunks(
            session,
            base.id,
            doc_id,
            [
                Chunk(
                    ordinal=0,
                    text="本月目录与摘要介绍。",
                    heading_path="",
                    locator=Locator(),
                    token_count=12,
                ),
                Chunk(
                    ordinal=1,
                    text="本月制丝车间电单耗为251度/吨烟丝。",
                    heading_path="制丝车间",
                    locator=Locator(),
                    token_count=20,
                ),
            ],
        )
        found = await TrgmKeywordIndex().search(
            session,
            KeywordQuery(base_id=base.id, text="2026年5月 电单耗", limit=5),
        )
        glued = await TrgmKeywordIndex().search(
            session,
            KeywordQuery(
                base_id=base.id, text="2026年5月制丝车间 电单耗", limit=5
            ),
        )
        compound = await TrgmKeywordIndex().search(
            session,
            KeywordQuery(
                base_id=base.id, text="2026年5月制丝车间电耗", limit=5
            ),
        )
        unrelated = await TrgmKeywordIndex().search(
            session,
            KeywordQuery(
                base_id=base.id, text="2026年5月 冷却水出口温度", limit=5
            ),
        )
    assert [item.chunk_id for item in found] == [chunks[1]]
    assert [item.chunk_id for item in glued] == [chunks[1]]
    assert [item.chunk_id for item in compound] == [chunks[1]]
    assert unrelated == []


async def test_2048_staged_vectors_publish_and_search(
    db_sessions: object,
) -> None:
    """验证 2048 维暂存向量可发布并按同一宽度检索。Args: db_sessions。"""
    dimensions = 2048
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base, document, chunks = await _base_with_chunks(session, ["起重设备"])
        attempt = uuid.uuid4()
        vector = _vector(dimensions, 1.0, 0.25)
        assert (
            await reembedding.index_dimensions(session, dimensions)
            == dimensions
        )
        await ingest_vectors.stage(session, document, attempt, 0, [vector])
        written = await ingest_vectors.write_staged_vectors(
            session,
            base,
            document,
            attempt,
            ingest_vectors.VectorTarget(None, "fake", dimensions),
        )
        assert written == 1
        await ingest_vectors.discard(session, document, attempt, dimensions)
        found = await PgVectorIndex(dimensions).search(
            session,
            VectorQuery(model_tag="fake", base_id=base, vector=vector, limit=1),
        )
        assert [row.chunk_id for row in found] == chunks
        definition = await session.scalar(
            text(
                "SELECT pg_get_indexdef("
                "'knowledge.ix_kb_chunk_embeddings_2048_hnsw'::regclass)"
            )
        )
        assert "halfvec_cosine_ops" in definition


async def test_2048_reembedding_publishes_wide_generation(
    db_sessions: Sessions,
) -> None:
    """验证 2048 维重嵌发布后可按新代次检索。Args: db_sessions。"""
    dimensions = 2048
    base, _doc, chunks = await corpus(db_sessions)
    job = await start_job(
        db_sessions, base, uuid.uuid4(), local_space(dimensions)
    )
    worker = ReembeddingSteps(
        db_sessions, LocalEmbedder(dimensions), unchanged, 2
    )
    assert await worker.run_one()
    assert await worker.run_one()
    assert await worker.run_one()
    async with db_sessions() as session:
        row = await session.get(KnowledgeBase, base)
        assert row is not None
        assert row.active_embedding_generation_id == job.id
        assert await reembedding.count_vectors(session, job.id, dimensions) == 3
        assert await reembedding.count_vectors(session, job.id) == 0
        found = await PgVectorIndex(dimensions).search(
            session,
            VectorQuery(
                model_tag="",
                generation_id=job.id,
                base_id=base,
                vector=_vector(dimensions, 1.0),
                limit=3,
            ),
        )
        assert {result.chunk_id for result in found} == set(chunks)
