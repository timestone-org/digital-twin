"""验证无 AI 部署及关键词检索模式不访问模型、向量与索引状态。"""

from collections.abc import AsyncIterator
from dataclasses import replace

import httpx
import pytest
from conftest import AppContext
from integration.collect_helpers import create_points, create_source, point_item
from pydantic import SecretStr
from sqlalchemy import event

from platform_server.ai_client import AiClient
from platform_server.apps.collect.api import point_matches
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.services.point_search import PointSearch

pytestmark = pytest.mark.requires_postgres
URL = "/api/v1/platform/collect-point-matches"  # 点位检索接口路径


@pytest.fixture
async def no_vectors(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[list[str]]:
    """监听并记录请求期间执行的查询语句。Args: app_context, monkeypatch。"""
    queries: list[str] = []
    connection = await app_context.session.connection()

    def observe(*args: object) -> None:
        """记录单条待执行查询语句。Args: args。"""
        queries.append(str(args[2]))

    def build(_db: object, ai: AiClient | None) -> PointSearch:
        """构造使用当前测试会话的点位检索服务。Args: _db, ai。"""
        return PointSearch(app_context.sessions, ai)

    monkeypatch.setattr(point_matches, "PointSearch", build)
    event.listen(connection.sync_connection, "before_cursor_execute", observe)
    try:
        yield queries
    finally:
        event.remove(
            connection.sync_connection, "before_cursor_execute", observe
        )


async def test_no_ai_preserves_rank_scope_and_description_without_index(
    app_context: AppContext, no_vectors: list[str]
) -> None:
    """验证无 AI 模式下检索排序、作用域与描述匹配不依赖索引。

    Args: app_context, no_vectors。
    """
    api = app_context.client
    source = await create_source(api)
    other = await create_source(api, code="other")
    await create_points(
        api,
        source["id"],
        point_item("K01"),
        point_item("K01-B", description="北车间送风"),
    )
    await create_points(api, other["id"], point_item("K01"))
    no_vectors.clear()
    for keyword, expected in (
        ("k01", ["K01", "K01-B"]),
        ("北车间", ["K01-B"]),
        ("没有匹配", []),
    ):
        response = await api.get(
            URL, params={"q": keyword, "source_id": source["id"]}
        )
        assert response.status_code == 200
        data = response.json()["data"]
        assert [row["code"] for row in data["items"]] == expected
        assert {row["source_id"] for row in data["items"]} <= {source["id"]}
        assert data["mode"] == "keyword"
        assert data["pending_count"] == 0
        assert data["note"] is None
    sql = " ".join(no_vectors).lower()
    assert "collect_points" in sql
    assert "collect_point_embeddings" not in sql
    assert "pg_extension" not in sql


async def test_keyword_request_skips_configured_ai(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证显式关键词检索跳过已配置的模型服务。

    Args: app_context, monkeypatch。
    """
    requests: list[httpx.Request] = []

    def reached(request: httpx.Request) -> httpx.Response:
        """记录外部模型请求并返回不可用响应。Args: request。"""
        requests.append(request)
        return httpx.Response(503)

    ai = AiClient(
        "http://fixture.invalid",
        SecretStr("fixture"),
        transport=httpx.MockTransport(reached),
    )
    app = app_context.client._transport.app
    monkeypatch.setattr(
        app.state, "container", replace(app.state.container, ai=ai)
    )
    try:
        api = app_context.client
        response = await api.get(URL, params={"q": "K01", "semantic": False})
        assert response.status_code == 200
        assert not requests
        assert response.json()["data"]["note"] is None
        fallback = await api.get(URL, params={"q": "K01"})
        assert fallback.status_code == 200
        assert len(requests) == 1
        assert "暂不可用" in fallback.json()["data"]["note"]
    finally:
        await ai.close()


@pytest.mark.parametrize("late", [None, [1.0, 0.0]])
async def test_late_old_model_cannot_overwrite_new_success(
    app_context: AppContext, late: list[float] | None
) -> None:
    """验证迟到的旧模型写入不会覆盖新模型成功结果。

    Args: app_context, late。
    """
    source = await create_source(app_context.client)
    await create_points(app_context.client, source["id"])
    db = app_context.session
    first = (await point_semantic.pending(db, "old"))[0]
    second = (await point_semantic.pending(db, "new"))[0]
    await point_semantic.save(db, second, "new", [0.0, 1.0])
    await point_semantic.save(db, first, "old", late)
    assert await point_semantic.pending(db, "new") == []


async def test_failed_refresh_does_not_erase_other_space(
    app_context: AppContext,
) -> None:
    """验证单模型空间刷新失败不会清除其他空间索引。Args: app_context。"""
    source = await create_source(app_context.client)
    await create_points(app_context.client, source["id"])
    db = app_context.session
    item = (await point_semantic.pending(db, "published"))[0]
    await point_semantic.save(db, item, "published", [0.0, 1.0])
    stale = (await point_semantic.pending(db, "old-worker"))[0]
    await point_semantic.save(db, stale, "old-worker", None)
    assert await point_semantic.pending(db, "published") == []
