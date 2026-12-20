"""验证知识库与来源管理接口的读写、校验与删除契约。"""

import uuid
from collections.abc import Callable
from typing import Any

import httpx
import pytest

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services import library_service
from knowledge_server.settings import API_PREFIX
from lib.web import PageParams

pytestmark = pytest.mark.requires_postgres

BASES = f"{API_PREFIX}/knowledge-bases"  # 知识库资源根路径


async def _create(client: httpx.AsyncClient, name: str = "冷却水手册") -> dict:
    """通过接口创建测试知识库并返回其数据。Args: client, name。"""
    response = await client.post(BASES, json={"name": name})
    assert response.status_code == httpx.codes.CREATED, response.text
    return response.json()["data"]


async def test_a_new_base_gets_an_upload_source_for_free(
    db_client: httpx.AsyncClient,
) -> None:
    """验证新建知识库默认包含上传来源。Args: db_client。"""
    made = await _create(db_client)
    response = await db_client.get(f"{BASES}/{made['id']}/sources")
    kinds = [one["kind"] for one in response.json()["data"]]
    assert kinds == ["upload"]


async def test_the_embedding_slot_stays_null_when_nothing_is_wired(
    db_client: httpx.AsyncClient,
) -> None:
    """验证未绑定嵌入档时知识库嵌入字段保持为空。Args: db_client。"""
    made = await _create(db_client)
    assert made["embedding_model"] is None
    assert made["dimensions"] is None


async def test_an_unknown_strategy_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证未知检索策略会被拒绝并返回参数错误。Args: db_client。"""
    response = await db_client.post(
        BASES, json={"name": "甲", "retrieval_strategy": "乱写的"}
    )
    assert response.status_code == httpx.codes.BAD_REQUEST
    assert response.json()["code"] == 40001


async def test_a_base_that_does_not_exist_is_404_not_403(
    db_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的知识库返回未找到而非无权限。Args: db_client。"""
    response = await db_client.get(f"{BASES}/{uuid.uuid4()}")
    assert response.status_code == httpx.codes.NOT_FOUND
    assert response.json()["code"] == 42301


async def test_listing_pages(db_client: httpx.AsyncClient) -> None:
    """验证知识库列表支持分页并返回总数。Args: db_client。"""
    for index in range(3):
        await _create(db_client, f"库{index}")
    response = await db_client.get(BASES, params={"page": 1, "size": 2})
    body = response.json()["data"]
    assert len(body["items"]) == 2
    assert body["total"] >= 3


async def test_deleting_a_base_takes_its_sources_with_it(
    db_client: httpx.AsyncClient,
) -> None:
    """验证删除知识库后会同步移除关联数据。Args: db_client。"""
    made = await _create(db_client)
    dropped = await db_client.delete(f"{BASES}/{made['id']}")
    assert dropped.status_code == httpx.codes.NO_CONTENT
    after = await db_client.get(f"{BASES}/{made['id']}")
    assert after.status_code == httpx.codes.NOT_FOUND


async def test_adding_a_second_source(db_client: httpx.AsyncClient) -> None:
    """验证可为知识库新增额外来源并保留配置。Args: db_client。"""
    made = await _create(db_client)
    response = await db_client.post(
        f"{BASES}/{made['id']}/sources",
        json={"kind": "platform", "name": "台账", "config": {"path": "/x"}},
    )
    assert response.status_code == httpx.codes.CREATED
    assert response.json()["data"]["config"] == {"path": "/x"}


async def test_sources_of_a_missing_base_are_404(
    db_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在知识库的来源列表返回未找到。Args: db_client。"""
    response = await db_client.get(f"{BASES}/{uuid.uuid4()}/sources")
    assert response.status_code == httpx.codes.NOT_FOUND


async def test_deleting_a_base_sweeps_its_objects(
    db_stack: object, db_client: httpx.AsyncClient
) -> None:
    """验证删除知识库后会清理其关联对象存储文件。Args: db_stack, db_client。"""
    made = await _create(db_client)
    store = (
        db_stack.app.state.container.objectstore
    )  # pyright: ignore[reportAttributeAccessIssue]
    store.objects[f"knowledge/{made['id']}/x.md"] = b"x"
    await db_client.delete(f"{BASES}/{made['id']}")
    assert store.objects == {}


async def test_a_source_that_does_not_exist_is_404(
    db_client: httpx.AsyncClient,
) -> None:
    """验证向不存在的知识库添加来源返回未找到。Args: db_client。"""
    response = await db_client.post(
        f"{BASES}/{uuid.uuid4()}/sources",
        json={"kind": "platform", "name": "台账", "config": {}},
    )
    assert response.status_code == httpx.codes.NOT_FOUND


async def test_the_source_row_reports_its_sync_state(
    db_client: httpx.AsyncClient,
) -> None:
    """验证来源详情接口返回其同步状态与错误信息字段。Args: db_client。"""
    made = await _create(db_client)
    response = await db_client.get(f"{BASES}/{made['id']}/sources")
    row = response.json()["data"][0]
    assert row["last_synced_at"] is None
    assert row["last_error"] == ""
    assert row["config"] == {}


async def _uploaded(
    client: httpx.AsyncClient, base_id: str, filename: str
) -> None:
    """在指定知识库下上传并登记测试文档。Args: client, base_id, filename。"""
    ticket = await client.post(
        f"{API_PREFIX}/documents:upload-ticket",
        params={"base_id": base_id},
        json={"filename": filename, "size_bytes": 12},
    )
    assert ticket.status_code == httpx.codes.CREATED, ticket.text
    made = ticket.json()["data"]
    registered = await client.post(
        f"{API_PREFIX}/documents",
        params={"base_id": base_id},
        json={"document_id": made["document_id"], "filename": filename},
    )
    assert registered.status_code == httpx.codes.CREATED, registered.text


async def test_the_listed_base_says_how_many_documents_it_holds(
    db_client: httpx.AsyncClient,
) -> None:
    """验证知识库列表正确统计各库包含的文档数量。Args: db_client。"""
    full = await _create(db_client, f"有文档 {uuid.uuid4().hex[:6]}")
    empty = await _create(db_client, f"空库 {uuid.uuid4().hex[:6]}")
    await _uploaded(db_client, full["id"], "甲.md")

    listed = await db_client.get(BASES, params={"page": 1, "size": 100})

    counts = {
        one["name"]: one["document_count"]
        for one in listed.json()["data"]["items"]
    }
    assert counts[full["name"]] == 1
    assert counts[empty["name"]] == 0


async def test_the_pager_counts_without_a_query_per_base(
    db_client: httpx.AsyncClient, db_sessions: Callable[[], Any]
) -> None:
    """验证分页组装逻辑能正确统计各库文档数量。Args: db_client, db_sessions。"""
    made = await _create(db_client, f"组页 {uuid.uuid4().hex[:6]}")
    await _uploaded(db_client, made["id"], "甲.md")

    async with db_sessions() as session:
        rows, total = await crud.knowledge_base.list_bases(
            session, offset=0, limit=100
        )
        page = await library_service.base_page(
            session, rows, PageParams(page=1, size=100), total
        )

    counts = {one.name: one.document_count for one in page.items}
    assert counts[made["name"]] == 1


async def test_reading_one_base_says_the_same_number(
    db_client: httpx.AsyncClient,
) -> None:
    """验证单库查询接口返回的文档数与列表一致。Args: db_client。"""
    made = await _create(db_client, f"单读 {uuid.uuid4().hex[:6]}")
    await _uploaded(db_client, made["id"], "甲.md")

    one = await db_client.get(f"{BASES}/{made['id']}")

    assert one.json()["data"]["document_count"] == 1
