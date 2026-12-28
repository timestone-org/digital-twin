"""验证三库适配集成回归修复的单元测试。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from datetime import UTC
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient, Database, register_paired_session
from platform_server.ai_client import AiClient
from platform_server.apps.collect.api import point_embeddings, point_matches
from platform_server.apps.collect.crud import point_semantic_split
from platform_server.apps.collect.crud import (
    point_semantic_split_search as split_search_module,
)
from platform_server.apps.collect.services import (
    point_embedding as embedding_module,
)
from platform_server.apps.collect.services import point_search as search_module
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
    open_point_sessions,
    purge_point_embeddings_best_effort,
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
            database=shared,
            resolved_vector_database=shared,
            vector_milvus_client=None,
            ai="ai-client",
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
            database=primary,
            resolved_vector_database=vector,
            vector_milvus_client=None,
            ai=None,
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


async def test_open_point_sessions_handles_single_split_and_milvus_modes() -> (
    None
):
    """验证共享会话打开助手在单库、分库与 Milvus 模式下按需开启向量库会话。"""
    rel_session = cast("AsyncSession", MagicMock(spec=AsyncSession))
    vec_session = cast("AsyncSession", MagicMock(spec=AsyncSession))
    primary = _StubSessions(rel_session)
    vector_opened = 0

    class _CountingSessions:
        """记录会话开启次数的测试会话工厂。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """累加计数并产出预设向量会话。"""
            nonlocal vector_opened
            vector_opened += 1
            yield vec_session

    vector = _CountingSessions()
    fake_client = cast("AsyncMilvusClient", object())

    async with AsyncExitStack() as stack:
        first, second = await open_point_sessions(stack, primary, None)
        assert first is rel_session
        assert second is rel_session

    async with AsyncExitStack() as stack:
        first, second = await open_point_sessions(stack, primary, primary)
        assert first is rel_session
        assert second is rel_session

    async with AsyncExitStack() as stack:
        first, second = await open_point_sessions(
            stack, primary, vector, vector_client=fake_client
        )
        assert first is rel_session
        assert second is rel_session
    assert vector_opened == 0

    async with AsyncExitStack() as stack:
        first, second = await open_point_sessions(stack, primary, vector)
        assert first is rel_session
        assert second is vec_session
    assert vector_opened == 1


async def test_purge_point_embeddings_best_effort_handles_all_backends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证共享向量清理助手覆盖空列表、Milvus 与独立 PG 会话的成功和回滚路径。

    Args: monkeypatch。
    """
    primary = MagicMock(spec=AsyncSession)
    vector = MagicMock(spec=AsyncSession)
    vector.commit = AsyncMock()
    vector.rollback = AsyncMock()
    milvus_purge = AsyncMock()
    pg_purge = AsyncMock()
    monkeypatch.setattr(
        embedding_module, "purge_point_embeddings_milvus", milvus_purge
    )
    monkeypatch.setattr(embedding_module, "purge_point_embeddings", pg_purge)
    point_ids = (uuid.uuid4(),)
    fake_client = cast("AsyncMilvusClient", object())

    assert (
        await purge_point_embeddings_best_effort(
            primary, vector, fake_client, ()
        )
        is None
    )
    milvus_purge.assert_not_awaited()
    pg_purge.assert_not_awaited()

    assert (
        await purge_point_embeddings_best_effort(primary, None, None, point_ids)
        is None
    )
    assert (
        await purge_point_embeddings_best_effort(
            primary, primary, None, point_ids
        )
        is None
    )
    pg_purge.assert_not_awaited()

    assert (
        await purge_point_embeddings_best_effort(
            primary, vector, None, point_ids
        )
        is None
    )
    pg_purge.assert_awaited_once_with(vector, point_ids)
    vector.commit.assert_awaited_once()
    vector.rollback.assert_not_awaited()

    pg_purge.reset_mock()
    vector.commit.reset_mock()
    pg_purge.side_effect = RuntimeError("pg purge boom")
    pg_error = await purge_point_embeddings_best_effort(
        primary, vector, None, point_ids
    )
    assert isinstance(pg_error, RuntimeError)
    vector.rollback.assert_awaited_once()

    assert (
        await purge_point_embeddings_best_effort(
            primary, vector, fake_client, point_ids
        )
        is None
    )
    milvus_purge.assert_awaited_once_with(fake_client, point_ids)

    milvus_purge.side_effect = OSError("milvus purge boom")
    milvus_error = await purge_point_embeddings_best_effort(
        primary, vector, fake_client, point_ids
    )
    assert isinstance(milvus_error, OSError)


@pytest.mark.parametrize("batch_size", [0, -5], ids=["zero", "negative"])
async def test_split_pending_returns_empty_for_non_positive_batch_size(
    batch_size: int,
) -> None:
    """验证非正批大小时 split_pending 直接返回空列表且不访问数据库。

    Args: batch_size。
    """
    primary = MagicMock(spec=AsyncSession)
    vector = MagicMock(spec=AsyncSession)
    result = await point_semantic_split.split_pending(
        primary, vector, "sig-1", batch_size
    )
    assert result == []
    primary.execute.assert_not_called()
    vector.execute.assert_not_called()


async def test_split_search_lexical_only_and_point_embeddings_pg_wiring(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证纯词法分支复用共享格式化及非 Milvus 路由正确透传向量会话工厂。

    Args: monkeypatch。
    """
    point_id = uuid.uuid4()
    source_id = uuid.uuid4()
    sample = point_semantic_split.CatalogPoint(
        point_id=point_id,
        source_id=source_id,
        node_key=f"{source_id}:K01",
        code="K01",
        name="一号冷机供水温度",
        description=None,
        unit="℃",
        source_name="冷站 PLC",
        source_protocol="opcua",
        is_enabled=True,
        content="K01\n一号冷机供水温度",
        content_hash="abc123",
    )
    monkeypatch.setattr(
        split_search_module,
        "load_lexical_candidates",
        AsyncMock(return_value=[sample]),
    )
    rows, pending = await split_search_module.split_search(
        cast("AsyncSession", MagicMock(spec=AsyncSession)),
        cast("AsyncSession", MagicMock(spec=AsyncSession)),
        query_lower="k01",
        compact_query="k01",
        tokens=["k01"],
        parameters={
            "query": "K01",
            "source_id": None,
            "limit": 5,
            "signature": None,
            "probe": None,
        },
    )
    assert pending == 0
    assert len(rows) == 1
    assert rows[0]["id"] == point_id
    assert rows[0]["is_exact"] is True

    primary_db = object()
    vector_db = object()
    container = cast(
        "Container",
        SimpleNamespace(
            database=primary_db,
            resolved_vector_database=vector_db,
            vector_milvus_client=None,
            ai=None,
        ),
    )
    recorded_read: list[tuple[object, object]] = []
    recorded_rebuild: list[tuple[object, object]] = []

    async def fake_read_status(
        _database: Any,
        _ai: Any,
        *,
        vector_database: Any = None,
        vector_client: Any = None,
    ) -> Any:
        """记录状态查询收到的向量库依赖参数。

        Args: _database, _ai, vector_database, vector_client。
        """
        recorded_read.append((vector_database, vector_client))
        return cast("Any", {"status": "ready"})

    async def fake_trigger_rebuild(
        _database: Any,
        _ai: Any,
        *,
        actor: str,
        mode: str = "full",
        wake: Any = None,
        vector_database: Any = None,
        vector_client: Any = None,
    ) -> Any:
        """记录重建触发收到的向量库依赖参数。

        Args: _database, _ai, actor, mode, wake, vector_database,
            vector_client。
        """
        del actor, mode, wake
        recorded_rebuild.append((vector_database, vector_client))
        return cast("Any", {"status": "rebuilding"})

    monkeypatch.setattr(
        point_embeddings.state_service, "read_status", fake_read_status
    )
    monkeypatch.setattr(
        point_embeddings.state_service, "trigger_rebuild", fake_trigger_rebuild
    )
    caller = cast("Any", SimpleNamespace(user_id=uuid.uuid4()))
    await point_embeddings.read_status(container, caller)
    assert recorded_read == [(vector_db, None)]

    gate = cast("Any", SimpleNamespace(caller=caller))
    await point_embeddings._trigger_rebuild(container, gate, "full")
    assert recorded_rebuild == [(vector_db, None)]
