"""两路索引各自的读写，打真库（ADR-0045）。

⚠ 只有真库能验这两路：向量那一路的 `vector` 列与 HNSW、关键词那一路的
trigram，全是数据库那一侧的东西。假件测出来的是「我写的 SQL 长什么样」。
"""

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
from knowledge_server.apps.knowledge.models import KnowledgeBase
from knowledge_server.apps.knowledge.services.chunking import Chunk
from knowledge_server.apps.knowledge.services.indexing import (
    KeywordQuery,
    PgVectorIndex,
    TrgmKeywordIndex,
    VectorDimensionMismatch,
    VectorQuery,
    VectorRows,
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
    """写进去的那条，用它自己当探针查回来必须排第一。"""
    db_dimensions = 2048 if is_wide else db_dimensions
    index = PgVectorIndex(dimensions=db_dimensions)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, _document_id, chunk_ids = await _base_with_chunks(
            session, ["甲", "乙"]
        )
        near = _vector(db_dimensions, 1.0, 0.2)
        far = _vector(db_dimensions, 0.0, 1.0)
        await index.upsert(
            session,
            VectorRows(
                base_id=base_id,
                model="fake",
                dimensions=db_dimensions,
                rows=((chunk_ids[0], near), (chunk_ids[1], far)),
            ),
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
    """⚠ 一个块只有一条向量：留两条的话检索会把同一段话召回两次，
    而两条里哪一条是新的从外面看不出来。"""
    index = PgVectorIndex(dimensions=db_dimensions)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, _document_id, chunk_ids = await _base_with_chunks(
            session, ["甲"]
        )
        for head in (1.0, 0.5):
            await index.upsert(
                session,
                VectorRows(
                    base_id=base_id,
                    model="fake",
                    dimensions=db_dimensions,
                    rows=((chunk_ids[0], _vector(db_dimensions, head)),),
                ),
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
    """⚠ 少了按库收窄，一个库的检索会命中另一个库的内容——
    而那是最难发现的一类越权。"""
    index = PgVectorIndex(dimensions=db_dimensions)
    probe = _vector(db_dimensions, 1.0)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        mine, _mine_doc, my_chunks = await _base_with_chunks(session, ["甲"])
        other, _other_doc, other_chunks = await _base_with_chunks(
            session, ["甲"]
        )
        for base_id, chunk_ids in ((mine, my_chunks), (other, other_chunks)):
            await index.upsert(
                session,
                VectorRows(
                    base_id=base_id,
                    model="fake",
                    dimensions=db_dimensions,
                    rows=((chunk_ids[0], probe),),
                ),
            )
        found = await index.search(
            session,
            VectorQuery(model_tag="fake", base_id=mine, vector=probe, limit=10),
        )
    assert [one.chunk_id for one in found] == [my_chunks[0]]


async def test_a_wrong_width_is_refused_by_name(
    db_sessions: object, db_dimensions: int
) -> None:
    """⚠ 维数对不上时自己先说清楚：Postgres 那条「expected N dimensions」里
    既没有模型名也没有那个环境变量的名字，而这件事只有一种修法。"""
    index = PgVectorIndex(dimensions=db_dimensions)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, _document_id, chunk_ids = await _base_with_chunks(
            session, ["甲"]
        )
        with pytest.raises(
            VectorDimensionMismatch, match="KNOWLEDGE_EMBEDDING_DIMENSIONS"
        ):
            await index.upsert(
                session,
                VectorRows(
                    base_id=base_id,
                    model="fake",
                    dimensions=db_dimensions - 1,
                    rows=((chunk_ids[0], _vector(db_dimensions - 1, 1.0)),),
                ),
            )


async def test_deleting_a_chunk_takes_its_vector_with_it(
    db_sessions: object, db_dimensions: int
) -> None:
    """⚠ 级联删是库上那条外键在守：漏了它，删过的块还会被召回，
    而点开出处是一片空白。"""
    index = PgVectorIndex(dimensions=db_dimensions)
    probe = _vector(db_dimensions, 1.0)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base_id, document_id, chunk_ids = await _base_with_chunks(
            session, ["甲"]
        )
        await index.upsert(
            session,
            VectorRows(
                base_id=base_id,
                model="fake",
                dimensions=db_dimensions,
                rows=((chunk_ids[0], probe),),
            ),
        )
        # 整份文档的块整体替换成空 = 删块；向量随外键级联走
        await crud.chunk.replace_chunks(session, base_id, document_id, [])
        found = await index.search(
            session,
            VectorQuery(
                model_tag="fake", base_id=base_id, vector=probe, limit=5
            ),
        )
    assert found == []


async def test_trgm_ranks_by_similarity(db_sessions: object) -> None:
    """⚠ Postgres 内建分词不切中文：`to_tsvector` 给出的是整串一个词，
    任何一次部分匹配都命不中。trigram 是中文这一侧唯一能用的排序。"""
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
    """⚠ 不拦的话，一次没填关键词的检索会把整个库倒出来。"""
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
    """⚠ 两路都要按库收窄：漏一路就够了——那一路召回的内容属于别的库。"""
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
    """2048 维暂存、原索引发布和近邻读取使用同一宽度。"""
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
    """完整重嵌发布后，检索按代次读取独立的 2048 维表。"""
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
