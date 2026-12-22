"""验证三库适配集成回归修复的单元测试。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database, register_paired_session
from platform_server.ai_client import AiClient
from platform_server.apps.collect.api import point_matches
from platform_server.apps.collect.services import point_search as search_module
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
)
from platform_server.apps.collect.services.point_search import PointSearch
from platform_server.apps.dataset.formula import build_plan
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable
from platform_server.apps.dataset.services import record_write
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.apps.dataset.services.record_values import Actor
from platform_server.apps.dataset.services.sessions import (
    ReadReleasedSessions,
    Sessions,
    release_read_session,
)
from platform_server.container import Container, _build_state_database
from platform_server.settings import Settings

PROFILE = PointEmbeddingProfile(  # 单元测试用嵌入配置
    AiClient("http://ai.test", SecretStr("test")),
    "unit-space",
)


class _StubSessions:
    """产出指定模拟会话对象的最小会话工厂替身。"""

    def __init__(self, session: AsyncSession) -> None:
        """保存待产出的异步会话实例。Args: session。"""
        self._session = session

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """产出预设的异步会话。"""
        yield self._session


def test_point_matches_omits_vector_kwarg_when_same_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单库模式下构造点位搜索不传额外向量库关键字参数。

    Args: monkeypatch。
    """
    calls: list[tuple[object, object]] = []

    def two_arg(database: object, ai: object) -> str:
        """仅接收双位置参数的点位搜索桩。Args: database, ai。"""
        calls.append((database, ai))
        return "built"

    monkeypatch.setattr(point_matches, "PointSearch", two_arg)
    shared = object()
    container = cast(
        "Container",
        SimpleNamespace(
            database=shared, resolved_vector_database=shared, ai="ai-client"
        ),
    )

    assert point_matches.point_search(container, semantic=True) == "built"
    assert calls == [(shared, "ai-client")]


def test_point_matches_passes_vector_database_when_split() -> None:
    """验证独立向量库模式下构造点位搜索透传向量库连接池。"""
    primary = cast("Database", object())
    vector = cast("Database", object())
    container = cast(
        "Container",
        SimpleNamespace(
            database=primary, resolved_vector_database=vector, ai=None
        ),
    )

    built = point_matches.point_search(container, semantic=False)

    assert built.database is primary
    assert built.vector_database is vector


async def test_point_search_propagates_non_timeout_errors_on_same_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证同库部署下非超时数据库错误直接向上抛出而不静默降级。

    Args: monkeypatch。
    """
    session = cast("AsyncSession", MagicMock(spec=AsyncSession))
    sessions = _StubSessions(session)

    async def fake_profile(_ai: object) -> PointEmbeddingProfile:
        """返回测试嵌入配置。Args: _ai。"""
        return PROFILE

    async def boom_runtime(*_args: object, **_kwargs: object) -> object:
        """模拟运行态读取发生数据库异常。Args: _args, _kwargs。"""
        raise RuntimeError("db broken")

    monkeypatch.setattr(search_module, "load_profile", fake_profile)
    monkeypatch.setattr(search_module, "resolve_runtime_state", boom_runtime)

    with pytest.raises(RuntimeError, match="db broken"):
        await PointSearch(sessions, None).search("K01", None, 10)

    runtime = SimpleNamespace(
        is_rebuild_required=False, storage_signature="unit-space"
    )
    monkeypatch.setattr(
        search_module, "resolve_runtime_state", AsyncMock(return_value=runtime)
    )
    monkeypatch.setattr(
        search_module, "embed_texts", AsyncMock(return_value=[[1.0, 0.0]])
    )
    monkeypatch.setattr(
        search_module.point_semantic,
        "search",
        AsyncMock(side_effect=RuntimeError("query broken")),
    )

    with pytest.raises(RuntimeError, match="query broken"):
        await PointSearch(sessions, None).search("K01", None, 10)


async def test_point_search_degrades_when_split_vector_database_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证独立向量库不可达或检索失败时自动降级为关键词检索。

    Args: monkeypatch。
    """
    rel_session = cast("AsyncSession", MagicMock(spec=AsyncSession))
    vec_session = cast("AsyncSession", MagicMock(spec=AsyncSession))
    primary = _StubSessions(rel_session)
    vector = _StubSessions(vec_session)

    monkeypatch.setattr(
        search_module, "load_profile", AsyncMock(return_value=PROFILE)
    )
    monkeypatch.setattr(
        search_module,
        "resolve_runtime_state",
        AsyncMock(side_effect=OSError("vector down")),
    )
    monkeypatch.setattr(
        search_module.point_semantic,
        "search",
        AsyncMock(return_value=([], 0)),
    )

    probe_degraded = await PointSearch(
        primary, None, vector_database=vector
    ).search("K01", None, 10)
    assert probe_degraded.mode == "keyword"
    assert probe_degraded.note is not None

    runtime = SimpleNamespace(
        is_rebuild_required=False, storage_signature="unit-space"
    )
    monkeypatch.setattr(
        search_module, "resolve_runtime_state", AsyncMock(return_value=runtime)
    )
    monkeypatch.setattr(
        search_module, "embed_texts", AsyncMock(return_value=[[1.0, 0.0]])
    )
    monkeypatch.setattr(
        search_module.point_semantic,
        "search",
        AsyncMock(side_effect=[OSError("vector query fail"), ([], 0)]),
    )

    query_degraded = await PointSearch(
        primary, None, vector_database=vector
    ).search("K01", None, 10)
    assert query_degraded.mode == "keyword"
    assert query_degraded.note is not None


async def test_build_state_database_skips_single_pg_and_builds_for_mysql() -> (
    None
):
    """验证单库 PG 不额外建运行态池，而 MySQL 与独立时序库按需建池。"""
    base: dict[str, Any] = {
        "app_instance": "unit-1",
        "redis_host": "127.0.0.1",
        "edge_signing_secret": "s" * 32,
        "edge_service_key": "k" * 32,
        "collect_credential_secret": "c" * 32,
        "opcua_base_url": "http://127.0.0.1:8004",
        "realtime_base_url": "http://127.0.0.1:8005",
        "db_host": "127.0.0.1",
        "db_user": "dt",
        "db_password": "dt",
        "db_name": "dt",
        "sqlserver_host": "127.0.0.1",
        "sqlserver_user": "sa",
        "sqlserver_password": "sa",
        "sqlserver_database": "ems",
        "objectstore_endpoint": "http://127.0.0.1:9000",
        "objectstore_bucket": "unit-bucket",
        "objectstore_access_key": "access",
        "objectstore_secret_key": "secret-key-0123456789abcdef",
    }
    pg_settings = Settings.model_validate({**base, "db_engine": "postgresql"})
    assert _build_state_database(pg_settings) is None

    mysql_settings = Settings.model_validate(
        {
            **base,
            "db_engine": "mysql",
            "timeseries_host": "127.0.0.1",
            "timeseries_user": "dt",
            "timeseries_password": "dt",
            "timeseries_db": "dt",
        }
    )
    mysql_state = _build_state_database(mysql_settings)
    assert mysql_state is not None
    await mysql_state.dispose()


async def test_release_read_session_and_prepare_release_transactions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证只读会话释放会回滚主附会话，且 prepare 仅释放非活跃事务。

    Args: monkeypatch。
    """
    primary = MagicMock(spec=AsyncSession)
    primary.info = {}
    primary.rollback = AsyncMock()
    primary.expunge = MagicMock()
    secondary = MagicMock(spec=AsyncSession)
    secondary.rollback = AsyncMock()
    register_paired_session(primary, secondary)

    await release_read_session(primary)
    primary.rollback.assert_awaited_once()
    secondary.rollback.assert_awaited_once()

    primary.rollback.reset_mock()
    secondary.rollback.reset_mock()
    async with ReadReleasedSessions(primary).session() as opened:
        assert opened is primary
    primary.rollback.assert_awaited_once()
    secondary.rollback.assert_awaited_once()

    table = DatasetTable(
        id=uuid.uuid4(), code="t1", name="台账", collect_mode="manual"
    )
    column = DatasetColumn(
        id=uuid.uuid4(),
        table_id=table.id,
        key="v",
        name="值",
        data_type="number",
        source="manual",
    )
    scope = ComputeScope(build_plan([], known_keys={"v"}), {}, UTC)
    monkeypatch.setattr(
        record_write, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        record_write.column_crud,
        "list_by_table",
        AsyncMock(return_value=[column]),
    )
    monkeypatch.setattr(
        record_write, "build_scope", AsyncMock(return_value=scope)
    )
    seen_types: list[type[object]] = []

    async def fake_prepare_models(
        sessions: Sessions, current: ComputeScope
    ) -> ComputeScope:
        """记录传入的会话包装器类型。Args: sessions, current。"""
        seen_types.append(type(sessions))
        return current

    monkeypatch.setattr(record_write, "prepare_models", fake_prepare_models)
    writer = record_write.RecordWriter(
        dirty=MagicMock(),
        timezone=UTC,
        actor=Actor(user_id="u1", name="tester"),
        sessions=MagicMock(),
    )

    primary.in_transaction.return_value = False
    primary.rollback.reset_mock()
    await writer.prepare(table.id, session=primary)
    primary.rollback.assert_awaited_once()
    assert primary.expunge.call_count == 2

    primary.in_transaction.return_value = True
    primary.rollback.reset_mock()
    primary.expunge.reset_mock()
    await writer.prepare(table.id, session=primary)
    primary.rollback.assert_not_awaited()
    primary.expunge.assert_not_called()
    assert seen_types == [ReadReleasedSessions, record_write.BorrowedSessions]
