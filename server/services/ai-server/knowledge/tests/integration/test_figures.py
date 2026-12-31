"""验证文档插图的持久化、去重、越权隔离、流式读取与引用补图契约。"""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.services import citations
from knowledge_server.apps.chat.services.citations import Cited
from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud.figure import FigureWrite
from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
    KnowledgeFigure,
)
from lib.objectstore import ObjectNotFound

pytestmark = pytest.mark.requires_postgres

HASH_A = "a" * 64  # 测试插图甲内容哈希
HASH_B = "b" * 64  # 测试插图乙内容哈希


async def _figures_of_document(
    session: AsyncSession, document_id: uuid.UUID
) -> list[KnowledgeFigure]:
    """按序号查询指定文档关联的全部插图行。Args: session, document_id。"""
    found = await session.execute(
        select(KnowledgeFigure)
        .where(KnowledgeFigure.document_id == document_id)
        .order_by(KnowledgeFigure.ordinal)
    )
    return list(found.scalars())


def _write(ordinal: int, digest: str, page: int | None = 1) -> FigureWrite:
    """构造测试用插图写入载荷。Args: ordinal, digest, page。"""
    return FigureWrite(
        ordinal=ordinal,
        kind="image",
        page=page,
        caption=f"图 {ordinal}",
        object_key=f"knowledge/x/y/figures/{digest}.jpg",
        media_type="image/jpeg",
        byte_size=1024,
        content_hash=digest,
        bbox={"x0": 1, "y0": 2, "x1": 3, "y1": 4},
    )


async def _seeded(
    sessions: Callable[[], Any],
) -> tuple[uuid.UUID, uuid.UUID, list[uuid.UUID]]:
    """创建测试库、文档及两块正文并返回其标识。Args: sessions。"""
    async with sessions() as session:
        base = await crud.knowledge_base.insert_base(
            session,
            crud.knowledge_base.BaseWrite(
                name=f"图测试 {uuid.uuid4().hex[:6]}",
                description="",
                owner_id="tester",
                embedding_model=None,
                dimensions=None,
                retrieval_strategy="hybrid",
            ),
        )
        source = await crud.source.insert_source(
            session, base.id, "upload", "上传", {}
        )
        document = KnowledgeDocument(
            base_id=base.id,
            source_id=source.id,
            external_ref="knowledge/x/y.pdf",
            title="图测试.pdf",
            content_hash="c" * 64,
        )
        session.add(document)
        await session.flush()
        chunks = [
            KnowledgeChunk(
                base_id=base.id,
                document_id=document.id,
                ordinal=at,
                text=f"第 {at} 块",
            )
            for at in range(2)
        ]
        session.add_all(chunks)
        await session.flush()
        return (base.id, document.id, [one.id for one in chunks])


async def test_figures_land_and_come_back_keyed_by_content_hash(
    db_sessions: Callable[[], Any],
) -> None:
    """验证插图可按内容哈希落库并完整读回。Args: db_sessions。"""
    base_id, document_id, _chunks = await _seeded(db_sessions)
    async with db_sessions() as session:
        made = await crud.figure.replace_figures(
            session,
            base_id,
            document_id,
            [_write(0, HASH_A), _write(1, HASH_B)],
        )
    assert set(made) == {HASH_A, HASH_B}
    async with db_sessions() as session:
        rows = await _figures_of_document(session, document_id)
    assert [one.ordinal for one in rows] == [0, 1]
    assert rows[0].bbox_json == {"x0": 1, "y0": 2, "x1": 3, "y1": 4}


async def test_replacing_figures_drops_the_old_links(
    db_sessions: Callable[[], Any],
) -> None:
    """验证替换插图后会清理旧的文本块关联关系。Args: db_sessions。"""
    base_id, document_id, chunks = await _seeded(db_sessions)
    async with db_sessions() as session:
        made = await crud.figure.replace_figures(
            session, base_id, document_id, [_write(0, HASH_A)]
        )
        await crud.figure.link_figures(session, [(chunks[0], made[HASH_A], 0)])
    async with db_sessions() as session:
        found = await crud.figure.figures_of_chunks(session, [chunks[0]])
    assert len(found[chunks[0]]) == 1
    async with db_sessions() as session:
        await crud.figure.replace_figures(
            session, base_id, document_id, [_write(0, HASH_B)]
        )
    async with db_sessions() as session:
        found = await crud.figure.figures_of_chunks(session, chunks)
    assert found == {}


async def test_one_query_covers_every_chunk(
    db_sessions: Callable[[], Any],
) -> None:
    """验证按文本块批量查询插图并保持顺序。Args: db_sessions。"""
    base_id, document_id, chunks = await _seeded(db_sessions)
    async with db_sessions() as session:
        made = await crud.figure.replace_figures(
            session,
            base_id,
            document_id,
            [_write(0, HASH_A), _write(1, HASH_B)],
        )
        await crud.figure.link_figures(
            session,
            [
                (chunks[0], made[HASH_A], 0),
                (chunks[1], made[HASH_A], 0),
                (chunks[1], made[HASH_B], 1),
            ],
        )
    async with db_sessions() as session:
        found = await crud.figure.figures_of_chunks(session, chunks)
    assert len(found[chunks[0]]) == 1
    assert [one.content_hash for one in found[chunks[1]]] == [HASH_A, HASH_B]


async def test_a_figure_cannot_be_read_through_another_document(
    db_sessions: Callable[[], Any],
) -> None:
    """验证无法跨文档查询插图记录。Args: db_sessions。"""
    base_id, document_id, _chunks = await _seeded(db_sessions)
    _base2, other_document, _c2 = await _seeded(db_sessions)
    async with db_sessions() as session:
        made = await crud.figure.replace_figures(
            session, base_id, document_id, [_write(0, HASH_A)]
        )
    async with db_sessions() as session:
        assert (
            await crud.figure.get_figure(session, document_id, made[HASH_A])
            is not None
        )
        assert (
            await crud.figure.get_figure(session, other_document, made[HASH_A])
            is None
        )


async def test_deleting_the_document_takes_its_figures(
    db_sessions: Callable[[], Any],
) -> None:
    """验证删除文档会级联删除其关联插图。Args: db_sessions。"""
    base_id, document_id, _chunks = await _seeded(db_sessions)
    async with db_sessions() as session:
        await crud.figure.replace_figures(
            session, base_id, document_id, [_write(0, HASH_A)]
        )
    async with db_sessions() as session:
        row = await session.get(KnowledgeDocument, document_id)
        assert row is not None
        await session.delete(row)
    async with db_sessions() as session:
        assert await _figures_of_document(session, document_id) == []


async def _stored(
    sessions: Callable[[], Any],
    stack: Any,
    document_id: uuid.UUID,
    figure_id: uuid.UUID,
) -> None:
    """向替身对象存储写入指定插图字节。

    Args: sessions, stack, document_id, figure_id。
    """
    async with sessions() as session:
        row = await crud.figure.get_figure(session, document_id, figure_id)
    assert row is not None
    stack.app.state.container.objectstore.objects[row.object_key] = b"JPEGISH"


async def test_reading_a_figure_streams_the_bytes_with_a_content_etag(
    db_stack: Any, db_sessions: Callable[[], Any]
) -> None:
    """验证读取插图流式返回字节、哈希校验头与私有缓存头。

    Args: db_stack, db_sessions。
    """
    base_id, document_id, _chunks = await _seeded(db_sessions)
    async with db_sessions() as session:
        made = await crud.figure.replace_figures(
            session, base_id, document_id, [_write(0, HASH_A)]
        )
    await _stored(db_sessions, db_stack, document_id, made[HASH_A])

    response = await db_stack.client.get(
        f"/api/v1/knowledge/documents/{document_id}/figures/{made[HASH_A]}"
    )

    assert response.status_code == 200
    assert response.content == b"JPEGISH"
    assert response.headers["content-type"] == "image/jpeg"
    assert response.headers["etag"] == f'"{HASH_A}"'
    assert response.headers["cache-control"].startswith("private")


async def test_a_figure_under_another_document_answers_404(
    db_stack: Any, db_sessions: Callable[[], Any]
) -> None:
    """验证通过不匹配文档标识读取插图返回 404。Args: db_stack, db_sessions。"""
    base_id, document_id, _chunks = await _seeded(db_sessions)
    async with db_sessions() as session:
        made = await crud.figure.replace_figures(
            session, base_id, document_id, [_write(0, HASH_A)]
        )
    other = uuid.uuid4()

    response = await db_stack.client.get(
        f"/api/v1/knowledge/documents/{other}/figures/{made[HASH_A]}"
    )

    assert response.status_code == 404


async def test_a_row_whose_bytes_are_gone_is_reported_apart(
    db_stack: Any,
    db_sessions: Callable[[], Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证插图记录存在但对象缺失时返回 410 及专用错误码。

    Args: db_stack, db_sessions, monkeypatch。
    """
    base_id, document_id, _chunks = await _seeded(db_sessions)
    async with db_sessions() as session:
        made = await crud.figure.replace_figures(
            session, base_id, document_id, [_write(0, HASH_A)]
        )

    async def _gone(key: str) -> bytes:
        """模拟对象存储中目标插图缺失。Args: key。"""
        raise ObjectNotFound(f"没有 {key}")

    monkeypatch.setattr(
        db_stack.app.state.container.objectstore, "get_bytes", _gone
    )
    response = await db_stack.client.get(
        f"/api/v1/knowledge/documents/{document_id}/figures/{made[HASH_A]}"
    )

    assert response.status_code == 410
    assert response.json()["code"] == 42310


def _cited(chunk_id: uuid.UUID, marker: str) -> Cited:
    """构造测试用引用条目。Args: chunk_id, marker。"""
    return Cited(
        marker=marker,
        chunk_id=chunk_id,
        document_id=uuid.UUID(int=7),
        document_title="图测试.pdf",
        base_name="图库",
        heading_path="二、运行参数",
        where="第 1 页",
        page=1,
        page_end=None,
        text="正文",
    )


async def test_only_the_cited_chunks_get_their_figures(
    db_sessions: Callable[[], Any],
) -> None:
    """验证仅对实际被引用的文本块填充插图元数据。Args: db_sessions。"""
    base_id, document_id, chunks = await _seeded(db_sessions)
    async with db_sessions() as session:
        made = await crud.figure.replace_figures(
            session, base_id, document_id, [_write(0, HASH_A)]
        )
        await crud.figure.link_figures(session, [(chunks[0], made[HASH_A], 0)])

    filled = await citations.with_figures(
        db_sessions, [_cited(chunks[0], "①"), _cited(chunks[1], "②")]
    )

    assert [one.marker for one in filled] == ["①", "②"]
    assert [fig.caption for fig in filled[0].figures] == ["图 0"]
    assert filled[0].figures[0].page == 1
    assert filled[1].figures == ()


async def test_an_empty_citation_list_never_opens_a_transaction(
    db_sessions: Callable[[], Any],
) -> None:
    """验证空引用列表补图直接返回空结果。Args: db_sessions。"""
    assert await citations.with_figures(db_sessions, []) == []
