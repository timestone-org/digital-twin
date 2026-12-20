"""验证点位检索超时后的事务恢复、关键词降级与错误响应契约。"""

import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

import pytest
from conftest import AppContext
from integration.collect_helpers import create_points, create_source, point_item
from pydantic import SecretStr
from sqlalchemy import event
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import TimeoutError as DatabaseTimeoutError

from platform_server.ai_client import AiClient
from platform_server.apps.collect.api import point_matches
from platform_server.apps.collect.services import point_search as search_module
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
)
from platform_server.apps.collect.services.point_search import PointSearch

pytestmark = pytest.mark.requires_postgres
PROFILE = PointEmbeddingProfile(  # 测试嵌入配置
    AiClient("http://ai.test", SecretStr("test")),
    "timeout-space",
)


async def profile(_client: object) -> PointEmbeddingProfile:
    """返回测试嵌入配置。Args: _client。"""
    return PROFILE


async def embedded(_profile: object, texts: list[str]) -> list[list[float]]:
    """返回固定测试向量列表。Args: _profile, texts。"""
    return [[1.0, 0.0] for _ in texts]


@dataclass
class QueryFailure:
    """描述受控查询失败的次数、错误码与异常类型。"""

    remaining: int = 1
    sqlstate: str = "57014"
    error: Exception | None = None


@pytest.fixture
async def canceled_search(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[QueryFailure]:
    """在检索查询边界注入受控失败并恢复监听。Args: app_context, monkeypatch。"""
    failure = QueryFailure()
    connection = await app_context.session.connection()

    def cancel(*arguments: object) -> tuple[str, object]:
        """按配置触发查询失败或放行原始语句。Args: arguments。"""
        statement, parameters = arguments[2:4]
        assert isinstance(statement, str)
        if "ranked AS (" in statement and failure.remaining:
            failure.remaining -= 1
            if failure.error is not None:
                raise failure.error
            return (
                "DO $$ BEGIN RAISE EXCEPTION 'controlled query failure' "
                "USING ERRCODE = '" + failure.sqlstate + "'; END $$",
                (),
            )
        return statement, parameters

    event.listen(
        connection.sync_connection, "before_cursor_execute", cancel, retval=True
    )
    monkeypatch.setattr(search_module, "load_profile", profile)
    monkeypatch.setattr(search_module, "embed_texts", embedded)
    monkeypatch.setattr(
        point_matches,
        "PointSearch",
        lambda _database, _cipher: PointSearch(app_context.sessions, None),
    )
    try:
        yield failure
    finally:
        event.remove(
            connection.sync_connection, "before_cursor_execute", cancel
        )


async def test_query_timeout_rolls_back_before_filtered_keyword_fallback(
    app_context: AppContext, canceled_search: QueryFailure
) -> None:
    """验证语义检索超时后回退到带过滤的关键词检索。

    Args: app_context, canceled_search。
    """
    source = await create_source(app_context.client)
    other = await create_source(app_context.client, code="other")
    for source_id in (source["id"], other["id"]):
        await create_points(app_context.client, source_id, point_item("K01"))
    response = await app_context.client.get(
        "/api/v1/platform/collect-point-matches",
        params={"q": "K01", "source_id": source["id"], "limit": 20},
    )
    assert response.status_code == 200
    result = response.json()["data"]
    assert result["mode"] == "keyword"
    assert "超时" in result["note"]
    assert result["pending_count"] == 1
    assert [item["source_id"] for item in result["items"]] == [source["id"]]
    assert result["items"][0]["is_exact"] is True
    assert canceled_search.remaining == 0


async def test_keyword_timeout_returns_explicit_unavailable_response(
    app_context: AppContext, canceled_search: QueryFailure
) -> None:
    """验证关键词检索超时时返回明确的 503 不可用响应。

    Args: app_context, canceled_search。
    """
    canceled_search.remaining = 2
    response = await app_context.client.get(
        "/api/v1/platform/collect-point-matches", params={"q": "K11"}
    )
    assert response.status_code == 503
    assert response.json()["code"] == 51104
    assert "超时" in response.json()["message"]
    assert response.json()["data"] is None
    assert response.json()["trace_id"]


async def test_unrelated_database_errors_are_not_disguised_as_keyword_results(
    app_context: AppContext, canceled_search: QueryFailure
) -> None:
    """验证非超时数据库错误不会被静默降级为关键词结果。

    Args: app_context, canceled_search。
    """
    canceled_search.sqlstate = "22000"
    with pytest.raises(DBAPIError, match="controlled query failure"):
        await PointSearch(app_context.sessions, None).search("K01", None, 20)


async def test_timeout_fallback_does_not_invent_pending_points(
    app_context: AppContext, canceled_search: QueryFailure
) -> None:
    """验证超时降级时不会虚构待索引点位数量。

    Args: app_context, canceled_search。
    """
    result = await PointSearch(app_context.sessions, None).search(
        "K01", uuid.UUID(int=1), 20
    )
    assert result.items == []
    assert result.pending_count == 0
    assert result.mode == "keyword"
    assert canceled_search.remaining == 0


@pytest.mark.parametrize("error_type", [TimeoutError, DatabaseTimeoutError])
async def test_driver_timeouts_also_degrade_to_keyword_search(
    app_context: AppContext,
    canceled_search: QueryFailure,
    error_type: type[Exception],
) -> None:
    """验证驱动层超时同样会降级为关键词检索。

    Args: app_context, canceled_search, error_type。
    """
    canceled_search.error = error_type("controlled driver timeout")
    result = await PointSearch(app_context.sessions, None).search(
        "K01", None, 20
    )
    assert result.mode == "keyword"
    assert result.note is not None
    assert "超时" in result.note


async def test_keyword_only_timeout_is_not_repeated(
    app_context: AppContext,
    canceled_search: QueryFailure,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证纯关键词模式下检索超时不会重复重试查询。

    Args: app_context, canceled_search, monkeypatch。
    """

    async def missing_profile(_client: object) -> None:
        """模拟缺失嵌入配置。Args: _client。"""
        return None  # noqa: RET501  # 空桩函数返回 None

    monkeypatch.setattr(search_module, "load_profile", missing_profile)
    canceled_search.remaining = 2
    response = await app_context.client.get(
        "/api/v1/platform/collect-point-matches", params={"q": "K01"}
    )
    assert response.status_code == 503
    assert response.json()["code"] == 51104
    assert canceled_search.remaining == 1
