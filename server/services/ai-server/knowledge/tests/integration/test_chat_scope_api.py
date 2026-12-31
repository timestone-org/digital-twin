"""验证对话知识库范围读写与工具层越界拦截契约。"""

import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from integration.conftest import CommittingSession, DbStack
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.models import ChatMessage
from knowledge_server.apps.chat.services.citations import Ledger
from knowledge_server.apps.chat.services.scope import (
    ALL_BASES,
    BaseOutOfScope,
    BaseScope,
    ScopeBase,
)
from knowledge_server.apps.chat.services.tools.knowledge import (
    LIST_BASES,
    READ_CHUNK,
    SEARCH,
    KnowledgeTools,
)
from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services.chunking import Chunk
from knowledge_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

URL = f"{API_PREFIX}/chat-sessions"  # 对话会话接口路径
BASES = f"{API_PREFIX}/knowledge-bases"  # 知识库接口路径

Sessions = Callable[[], CommittingSession]


async def _base(client: httpx.AsyncClient, name: str) -> str:
    """创建知识库并返回其标识。Args: client, name。"""
    response = await client.post(BASES, json={"name": name})
    assert response.status_code == 201, response.text
    return str(response.json()["data"]["id"])


async def _create(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    """创建对话会话并返回响应数据。Args: client, body。"""
    response = await client.post(URL, json=body)
    assert response.status_code == 201, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


def _tools(sessions: Sessions, scope: BaseScope) -> KnowledgeTools:
    """构建绑定指定范围的知识库工具实例。Args: sessions, scope。"""

    @asynccontextmanager
    async def opened() -> AsyncIterator[AsyncSession]:
        """打开并返回测试数据库会话。"""
        async with sessions() as session:
            yield session

    return KnowledgeTools(
        sessions=opened, strategies=(), scope=scope, ledger=Ledger()
    )


async def _seed_chunk(sessions: Sessions, base_id: uuid.UUID) -> uuid.UUID:
    """为知识库创建测试文档与文本块并返回块标识。Args: sessions, base_id。"""
    document_id = uuid.uuid4()
    async with sessions() as session:
        source = await crud.source.insert_source(
            session, base_id, "upload", "上传", {}
        )
        await crud.document.insert_document(
            session,
            crud.document.DocumentWrite(
                document_id=document_id,
                base_id=base_id,
                source_id=source.id,
                external_ref="手册.md",
                title="手册.md",
                media_type="text/markdown",
                object_key="k",
                byte_size=8,
                content_hash=uuid.uuid4().hex * 2,
            ),
        )
        made = await crud.chunk.replace_chunks(
            session,
            base_id,
            document_id,
            [Chunk(ordinal=0, text="出口温度不得高于 65 ℃")],
        )
    return made[0]


async def test_a_new_session_defaults_to_every_base(
    db_client: httpx.AsyncClient,
) -> None:
    """验证未指定范围的新会话默认不限库。Args: db_client。"""
    made = await _create(db_client)

    assert made["base_scope"] is None


async def test_a_scope_comes_back_with_the_base_names(
    db_client: httpx.AsyncClient,
    db_sessions: Sessions,
) -> None:
    """验证会话范围返回值包含知识库名称。Args: db_client, db_sessions。"""
    base_id = await _base(db_client, "手册库")

    made = await _create(db_client, base_scope_ids=[base_id])
    async with db_sessions() as session:
        session.add(
            ChatMessage(
                session_id=uuid.UUID(made["id"]),
                seq=1,
                role="user",
                content_json={"text": "查看手册"},
            )
        )
    listed = await db_client.get(URL)
    detail = await db_client.get(f"{URL}/{made['id']}")

    assert made["base_scope"] == [
        {"base_id": base_id, "name": "手册库", "is_missing": False}
    ]
    rows = [
        one for one in listed.json()["data"]["items"] if one["id"] == made["id"]
    ]
    assert rows[0]["base_scope"][0]["name"] == "手册库"
    assert detail.json()["data"]["base_scope"][0]["name"] == "手册库"


async def test_an_empty_scope_is_refused(db_client: httpx.AsyncClient) -> None:
    """验证空范围列表会被拒绝。Args: db_client。"""
    response = await db_client.post(URL, json={"base_scope_ids": []})

    assert response.status_code == 400


async def test_a_base_that_does_not_exist_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证包含不存在知识库的范围请求会被拒绝。Args: db_client。"""
    response = await db_client.post(
        URL, json={"base_scope_ids": [str(uuid.uuid4())]}
    )

    assert response.status_code == 400
    assert response.json()["code"] == 42322


async def test_changing_the_scope_bumps_the_row_version(
    db_client: httpx.AsyncClient,
) -> None:
    """验证更新会话范围会递增行版本号。Args: db_client。"""
    made = await _create(db_client)
    base_id = await _base(db_client, "手册库")

    changed = await db_client.patch(
        f"{URL}/{made['id']}",
        json={"base_scope_ids": [base_id], "expected_version": 1},
    )

    assert changed.status_code == 200
    assert changed.json()["data"]["row_version"] == 2
    assert changed.json()["data"]["base_scope"][0]["base_id"] == base_id


async def test_a_stale_version_is_a_conflict_not_a_silent_overwrite(
    db_client: httpx.AsyncClient,
) -> None:
    """验证过期版本号更新范围会返回冲突。Args: db_client。"""
    made = await _create(db_client)
    base_id = await _base(db_client, "手册库")
    await db_client.patch(
        f"{URL}/{made['id']}", json={"base_scope_ids": [base_id]}
    )

    stale = await db_client.patch(
        f"{URL}/{made['id']}",
        json={"base_scope_ids": [base_id], "expected_version": 1},
    )

    assert stale.status_code == 409
    assert stale.json()["code"] == 42323


async def test_a_null_scope_widens_back_to_every_base(
    db_client: httpx.AsyncClient,
) -> None:
    """验证显式传入空值可将范围恢复为全部知识库。Args: db_client。"""
    base_id = await _base(db_client, "手册库")
    made = await _create(db_client, base_scope_ids=[base_id])

    widened = await db_client.patch(
        f"{URL}/{made['id']}", json={"base_scope_ids": None}
    )
    touched = await db_client.patch(f"{URL}/{made['id']}", json={})

    assert widened.json()["data"]["base_scope"] is None
    assert touched.json()["data"]["base_scope"] is None


async def test_a_deleted_base_stays_in_the_scope_and_says_so(
    db_client: httpx.AsyncClient,
) -> None:
    """验证已删除知识库仍保留在范围中并标记缺失。Args: db_client。"""
    base_id = await _base(db_client, "手册库")
    made = await _create(db_client, base_scope_ids=[base_id])

    dropped = await db_client.delete(f"{BASES}/{base_id}")
    detail = await db_client.get(f"{URL}/{made['id']}")
    scope = detail.json()["data"]["base_scope"]

    assert dropped.status_code in (200, 204)
    assert scope == [{"base_id": base_id, "name": "", "is_missing": True}]


async def test_list_bases_only_shows_the_ones_in_scope(
    db_stack: DbStack, db_sessions: Sessions
) -> None:
    """验证列库工具仅返回范围内的知识库。Args: db_stack, db_sessions。"""
    inside = uuid.UUID(await _base(db_stack.client, "范围内"))
    outside = uuid.UUID(await _base(db_stack.client, "范围外"))
    scope = BaseScope(
        bases=(ScopeBase(base_id=inside, name="范围内", is_missing=False),)
    )

    listed = await _tools(db_sessions, scope).run(LIST_BASES, {})
    every = await _tools(db_sessions, ALL_BASES).run(LIST_BASES, {})

    names = {one["name"] for one in listed["bases"]}
    assert names == {"范围内"}
    assert listed["total"] == 1
    assert "范围外" in {one["name"] for one in every["bases"]}
    assert str(outside) not in {one["id"] for one in listed["bases"]}


async def test_searching_a_base_outside_the_scope_is_an_honest_refusal(
    db_stack: DbStack, db_sessions: Sessions
) -> None:
    """验证检索范围外知识库会抛出越界异常。Args: db_stack, db_sessions。"""
    inside = uuid.UUID(await _base(db_stack.client, "范围内"))
    outside = uuid.UUID(await _base(db_stack.client, "范围外"))
    scope = BaseScope(
        bases=(ScopeBase(base_id=inside, name="范围内", is_missing=False),)
    )

    with pytest.raises(BaseOutOfScope, match="范围"):
        await _tools(db_sessions, scope).run(
            SEARCH, {"base_id": str(outside), "query": "出口温度"}
        )


async def test_reading_a_chunk_from_outside_the_scope_is_refused(
    db_stack: DbStack, db_sessions: Sessions
) -> None:
    """验证读取范围外文本块会抛出越界异常。Args: db_stack, db_sessions。"""
    inside = uuid.UUID(await _base(db_stack.client, "范围内"))
    outside = uuid.UUID(await _base(db_stack.client, "范围外"))
    chunk_id = await _seed_chunk(db_sessions, outside)
    scope = BaseScope(
        bases=(ScopeBase(base_id=inside, name="范围内", is_missing=False),)
    )

    with pytest.raises(BaseOutOfScope, match="范围"):
        await _tools(db_sessions, scope).run(
            READ_CHUNK, {"chunk_id": str(chunk_id)}
        )


async def test_reading_a_chunk_inside_the_scope_still_works(
    db_stack: DbStack, db_sessions: Sessions
) -> None:
    """验证读取范围内文本块可正常返回内容。Args: db_stack, db_sessions。"""
    inside = uuid.UUID(await _base(db_stack.client, "范围内"))
    chunk_id = await _seed_chunk(db_sessions, inside)
    scope = BaseScope(
        bases=(ScopeBase(base_id=inside, name="范围内", is_missing=False),)
    )

    found = await _tools(db_sessions, scope).run(
        READ_CHUNK, {"chunk_id": str(chunk_id)}
    )

    assert "出口温度" in found["text"]


async def test_list_bases_includes_ready_document_count_and_preview(
    db_stack: DbStack, db_sessions: Sessions
) -> None:
    """验证列库工具返回就绪文档数与预览标题。Args: db_stack, db_sessions。"""
    base_id = uuid.UUID(await _base(db_stack.client, "能耗库"))
    async with db_sessions() as session:
        source = await crud.source.insert_source(
            session, base_id, "upload", "上传", {}
        )
        ready_id = uuid.uuid4()
        pending_id = uuid.uuid4()
        for doc_id, title in (
            (ready_id, "2026年5月能耗分析报告.docx"),
            (pending_id, "待处理草稿.docx"),
        ):
            await crud.document.insert_document(
                session,
                crud.document.DocumentWrite(
                    document_id=doc_id,
                    base_id=base_id,
                    source_id=source.id,
                    external_ref=title,
                    title=title,
                    media_type="text/plain",
                    object_key=f"k/{doc_id}",
                    byte_size=8,
                    content_hash=uuid.uuid4().hex * 2,
                ),
            )
        await crud.document.mark_ready(
            session, ready_id, 3, datetime(2026, 12, 18, tzinfo=UTC)
        )
    scope = BaseScope(
        bases=(ScopeBase(base_id=base_id, name="能耗库", is_missing=False),)
    )

    listed = await _tools(db_sessions, scope).run(LIST_BASES, {})
    row = listed["bases"][0]
    assert row["document_count"] == 1
    assert row["documents_preview"] == ["2026年5月能耗分析报告.docx"]
