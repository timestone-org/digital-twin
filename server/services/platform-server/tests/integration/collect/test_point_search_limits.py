"""验证点位检索候选数量上限、精确匹配优先与数据源隔离。"""

import uuid

import pytest
from conftest import AppContext
from integration.collect_helpers import create_points, create_source, point_item
from pydantic import SecretStr

from platform_server.ai_client import AiClient
from platform_server.apps.collect.api import point_matches
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.services import point_search as search_module
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
)
from platform_server.apps.collect.services.point_search import PointSearch

pytestmark = pytest.mark.requires_postgres
MATCHES = "/api/v1/platform/collect-point-matches"  # 点位检索接口路径
PROFILE = PointEmbeddingProfile(  # 测试嵌入配置
    AiClient("http://ai.test", SecretStr("test")),
    "point-search-limits",
)


@pytest.fixture(autouse=True)
def same_connection_search(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    """为检索服务注入当前测试会话工厂。Args: app_context, monkeypatch。"""

    def build_search(_database: object, _cipher: object) -> PointSearch:
        """构造复用测试会话的检索服务实例。Args: _database, _cipher。"""
        return PointSearch(app_context.sessions, None)

    monkeypatch.setattr(point_matches, "PointSearch", build_search)


async def seed_points(context: AppContext) -> str:
    """创建超出默认候选数量的点位数据集。Args: context。"""
    source = await create_source(context.client)
    await create_points(
        context.client,
        source["id"],
        point_item("temperature"),
        *(point_item(f"temperature-{index:03d}") for index in range(105)),
    )
    return source["id"]


async def profile(_client: object) -> PointEmbeddingProfile:
    """返回固定测试嵌入配置。Args: _client。"""
    return PROFILE


async def embedded(_profile: object, texts: list[str]) -> list[list[float]]:
    """返回固定测试向量列表。Args: _profile, texts。"""
    return [[1.0, 0.0] for _ in texts]


async def index_points(context: AppContext) -> None:
    """为待索引点位分批写入测试向量。Args: context。"""
    while items := await point_semantic.pending(
        context.session, PROFILE.signature
    ):
        await point_semantic.save_many(
            context.session,
            items,
            PROFILE.signature,
            [[1.0, 0.0] for _ in items],
        )


@pytest.mark.parametrize("limit", [1, 20, 60, 100])
async def test_search_accepts_bounded_candidate_counts(
    app_context: AppContext, limit: int
) -> None:
    """验证检索接口支持指定范围内的候选数量上限。

    Args: app_context, limit。
    """
    source = await seed_points(app_context)
    response = await app_context.client.get(
        MATCHES,
        params={"q": "temperature", "source_id": source, "limit": limit},
    )
    assert response.status_code == 200
    result = response.json()["data"]
    assert len(result["items"]) == limit
    assert result["items"][0]["code"] == "temperature"
    assert result["items"][0]["is_exact"] is True


async def test_search_keeps_default_candidate_count(
    app_context: AppContext,
) -> None:
    """验证未指定数量上限时返回默认候选数量。Args: app_context。"""
    source = await seed_points(app_context)
    response = await app_context.client.get(
        MATCHES, params={"q": "temperature", "source_id": source}
    )
    assert response.status_code == 200
    assert len(response.json()["data"]["items"]) == 6


async def test_keyword_lane_returns_one_hundred_distinct_filtered_candidates(
    app_context: AppContext,
) -> None:
    """验证关键词检索返回百条去重且按数据源过滤的候选点位。

    Args: app_context。
    """
    source = await seed_points(app_context)
    other = await create_source(app_context.client, code="other-source")
    await create_points(
        app_context.client, other["id"], point_item("temperature")
    )
    found, pending = await point_semantic.search(
        app_context.session,
        {
            "source_id": uuid.UUID(source),
            "query": "temperature",
            "signature": "",
            "probe": None,
            "limit": 100,
        },
    )
    assert len(found) == 100
    assert len({one["node_key"] for one in found}) == 100
    assert {one["source_id"] for one in found} == {uuid.UUID(source)}
    assert found[0]["code"] == "temperature"
    assert found[0]["is_exact"] is True
    assert pending == 106


async def test_semantic_lane_returns_one_hundred_filtered_candidates(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证混合检索返回百条按数据源过滤的候选点位。

    Args: app_context, monkeypatch。
    """
    source = await seed_points(app_context)
    other = await create_source(app_context.client, code="other-source")
    await create_points(
        app_context.client, other["id"], point_item("unrelated")
    )
    await index_points(app_context)
    monkeypatch.setattr(search_module, "load_profile", profile)
    monkeypatch.setattr(search_module, "embed_texts", embedded)
    response = await app_context.client.get(
        MATCHES,
        params={"q": "设备热不热", "source_id": source, "limit": 100},
    )
    assert response.status_code == 200
    result = response.json()["data"]
    assert len(result["items"]) == 100
    assert len({one["node_key"] for one in result["items"]}) == 100
    assert {one["source_id"] for one in result["items"]} == {source}
    assert result["mode"] == "hybrid"
    assert result["pending_count"] == 0
    assert result["note"] is None
