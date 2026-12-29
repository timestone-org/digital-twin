"""验证知识库会话写门控装配与运行参数覆盖存储读写加锁契约。"""

import ast
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from ai_server.apps.runtime_params import store as runtime_store
from knowledge_server import deps as knowledge_deps
from knowledge_server import runtime_params_store, vector_session
from knowledge_server.apps.chat import deps as chat_deps
from knowledge_server.apps.chat.api import advance as advance_api
from knowledge_server.apps.chat.api import sessions as sessions_api
from knowledge_server.apps.chat.errors import ChatSessionNotFound
from knowledge_server.apps.chat.models import ChatSession
from knowledge_server.apps.chat.schemas import (
    ChatSessionCreateIn,
    ChatSessionUpdateIn,
)
from knowledge_server.apps.chat.services import scope as scope_service
from knowledge_server.apps.chat.services import session_service
from knowledge_server.apps.knowledge.api import (
    bases as bases_api,
)
from knowledge_server.apps.knowledge.api import (
    capabilities as capabilities_api,
)
from knowledge_server.apps.knowledge.api import (
    chunks as chunks_api,
)
from knowledge_server.apps.knowledge.api import (
    documents as documents_api,
)
from knowledge_server.apps.knowledge.api import (
    search as search_api,
)
from knowledge_server.apps.knowledge.crud import reembedding
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.container import build_container
from knowledge_server.settings import WIDE_EMBEDDING_DIMENSIONS, Settings
from knowledge_server.vector_session import (
    MILVUS_CLIENT_KEY,
    VECTOR_SESSION_KEY,
    paired_session_factory,
)
from lib.auth import CallerContext
from lib.db import MILVUS_CAPABILITIES, AsyncMilvusClient
from lib.utils.timeutils import utcnow
from lib.web.authdeps import REQUIRED_CODES_ATTR
from lib.web.write_gate import WriteGate


@asynccontextmanager
async def _sqlite_param_sessions() -> (
    AsyncGenerator[async_sessionmaker[AsyncSession]]
):
    """创建仅含知识库运行参数变更表的内存 SQLite 异步会话工厂。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "CREATE TABLE kb_runtime_param_changes ("
                "revision INTEGER PRIMARY KEY AUTOINCREMENT, "
                "overrides JSON NOT NULL, "
                "actor_id TEXT NOT NULL, "
                "created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)"
            )
        )
    maker = async_sessionmaker(
        engine.execution_options(schema_translate_map={"knowledge": None}),
        expire_on_commit=False,
    )
    try:
        yield maker
    finally:
        await engine.dispose()


def test_knowledge_write_context_returns_write_gate_with_receipt_session(
    settings: Settings,
) -> None:
    """验证知识库对话写依赖返回绑定请求事务会话的 WriteGate 实例。

    Args: settings。
    """
    container = build_container(settings)
    caller = CallerContext(
        uuid.uuid4(), "tester", "admin", frozenset({KNOWLEDGE_USE})
    )
    fake_session = cast("AsyncSession", object())
    gate = chat_deps.get_write_context(
        container, caller, "kb-idem-1", fake_session
    )
    assert isinstance(gate, WriteGate)
    assert gate.idempotency is container.idempotency
    assert gate.idempotency_key == "kb-idem-1"
    assert gate.caller is caller
    assert gate.receipt_session is fake_session
    assert sessions_api.WriteDep is not None


async def test_knowledge_runtime_params_store_reads_appends_and_locks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证知识库运行参数覆盖存储支持读写及按方言执行事务加锁。

    Args: monkeypatch。
    """
    async with _sqlite_param_sessions() as maker:
        async with maker() as session:
            assert await runtime_params_store.read_overrides(session) == {}
            assert (
                await runtime_params_store.read_overrides(
                    session, should_lock=True
                )
                == {}
            )
            await runtime_params_store.append_overrides(
                session, {"rerank_timeout_s": {"value": 12.0}}, "actor-kb"
            )
            await session.commit()
        async with maker() as session:
            loaded = await runtime_params_store.read_overrides(session)
            assert loaded == {"rerank_timeout_s": {"value": 12.0}}

    executed: list[tuple[str, dict[str, object]]] = []

    class _PgSession:
        """记录 PostgreSQL 事务锁语句与标量查询的假会话。"""

        async def execute(
            self, statement: object, params: dict[str, object]
        ) -> None:
            """记录执行的 SQL 语句及参数。Args: statement, params。"""
            executed.append((str(statement), dict(params)))

        async def scalar(self, _statement: object) -> dict[str, object]:
            """返回预置覆盖记录字典。Args: _statement。"""
            return {"rerank_timeout_s": {"value": 8.0}}

    monkeypatch.setattr(
        runtime_store, "dialect_name_of", lambda _session: "postgresql"
    )
    pg_result = await runtime_params_store.read_overrides(
        cast("Any", _PgSession()), should_lock=True
    )
    assert pg_result == {"rerank_timeout_s": {"value": 8.0}}
    assert len(executed) == 1
    assert "pg_advisory_xact_lock" in executed[0][0]
    assert executed[0][1] == {"ns": runtime_store.LOCK_NAMESPACE, "key": 2}


async def test_require_session_checks_caller_ownership_directly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证知识库会话归属校验直接比对调用者用户标识。

    Args: monkeypatch。
    """
    owner_id = uuid.uuid4()
    other_id = uuid.uuid4()
    session_id = uuid.uuid4()
    owned = ChatSession(id=session_id, user_id=owner_id, title="t")

    async def fake_get(_session: object, _sid: uuid.UUID) -> ChatSession:
        """返回预置的会话记录。Args: _session, _sid。"""
        return owned

    monkeypatch.setattr(session_service.session_crud, "get", fake_get)
    owner_caller = CallerContext(
        user_id=owner_id,
        username="u1",
        role="operator",
        permissions=frozenset({KNOWLEDGE_USE}),
    )
    other_caller = CallerContext(
        user_id=other_id,
        username="u2",
        role="operator",
        permissions=frozenset({KNOWLEDGE_USE}),
    )
    found = await session_service.require_session(
        cast("AsyncSession", object()),
        chat_session_id=session_id,
        caller=owner_caller,
    )
    assert found is owned
    with pytest.raises(ChatSessionNotFound):
        await session_service.require_session(
            cast("AsyncSession", object()),
            chat_session_id=session_id,
            caller=other_caller,
        )


async def test_supports_width_delegates_to_index_dimensions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证向量维数校验复用轻量索引维数探测并与重嵌导出同源。

    Args: monkeypatch。
    """
    assert reembedding.index_dimensions is vector_session.index_dimensions
    calls: list[int] = []

    async def _fake_index_dimensions(
        _session: AsyncSession, dimensions: int = 0
    ) -> int | None:
        """记录被探测维数并返回固定维数。Args: _session, dimensions。"""
        calls.append(dimensions)
        return 1024 if dimensions != WIDE_EMBEDDING_DIMENSIONS else 2048

    monkeypatch.setattr(
        vector_session, "index_dimensions", _fake_index_dimensions
    )
    stub = cast("AsyncSession", object())
    assert await runtime_params_store.supports_width(stub, 0) is False
    assert await runtime_params_store.supports_width(stub, -16) is False
    assert calls == []
    assert await runtime_params_store.supports_width(stub, 1024) is True
    assert await runtime_params_store.supports_width(stub, 1536) is False
    assert (
        await runtime_params_store.supports_width(
            stub, WIDE_EMBEDDING_DIMENSIONS
        )
        is True
    )
    assert calls == [1024, 1536, WIDE_EMBEDDING_DIMENSIONS]


async def test_vector_session_index_dimensions_covers_pg_and_milvus() -> None:
    """验证轻量索引维数探测覆盖 PG 常规/宽布局、分库路由及 Milvus 边界。"""
    queried: list[str] = []

    class _WidthSession:
        """返回预设标量结果的假数据库会话。"""

        def __init__(
            self,
            result: object,
            *,
            info: dict[str, object] | None = None,
        ) -> None:
            """记录标量返回值与会话上下文。Args: result, info。"""
            self._result = result
            self.info: dict[str, object] = {} if info is None else info

        async def scalar(self, statement: object) -> object:
            """记录查询语句并返回预设值。Args: statement。"""
            queried.append(str(statement))
            return self._result

    assert (
        await vector_session.index_dimensions(
            cast("AsyncSession", _WidthSession(1024))
        )
        == 1024
    )
    assert "c.relkind = 'r'" in queried[-1]
    assert "NOT a.attisdropped" in queried[-1]
    assert "'kb_chunk_embeddings'" in queried[-1]
    assert "'kb_generation_embeddings'" in queried[-1]
    assert "'kb_ingest_vectors'" in queried[-1]
    assert (
        await vector_session.index_dimensions(
            cast("AsyncSession", _WidthSession(None)), 1024
        )
        is None
    )
    assert (
        await vector_session.index_dimensions(
            cast("AsyncSession", _WidthSession("1024")), 1024
        )
        is None
    )
    assert (
        await vector_session.index_dimensions(
            cast("AsyncSession", _WidthSession(WIDE_EMBEDDING_DIMENSIONS)),
            WIDE_EMBEDDING_DIMENSIONS,
        )
        == WIDE_EMBEDDING_DIMENSIONS
    )
    assert "'kb_chunk_embeddings_2048'" in queried[-1]
    assert "'kb_generation_embeddings_2048'" in queried[-1]
    assert "'kb_ingest_vectors_2048'" in queried[-1]

    dedicated = MagicMock(spec=AsyncSession)
    dedicated.scalar = AsyncMock(return_value=1536)
    split_main = _WidthSession(None, info={VECTOR_SESSION_KEY: dedicated})
    assert (
        await vector_session.index_dimensions(
            cast("AsyncSession", split_main), 1536
        )
        == 1536
    )
    dedicated.scalar.assert_awaited_once()

    queried.clear()
    milvus_session = cast(
        "AsyncSession",
        _WidthSession(
            1024, info={MILVUS_CLIENT_KEY: MagicMock(spec=AsyncMilvusClient)}
        ),
    )
    assert await vector_session.index_dimensions(milvus_session, 0) is None
    assert await vector_session.index_dimensions(milvus_session, -1) is None
    assert await vector_session.index_dimensions(milvus_session, 1) == 1
    assert (
        await vector_session.index_dimensions(
            milvus_session, MILVUS_CAPABILITIES.max_dimensions
        )
        == MILVUS_CAPABILITIES.max_dimensions
    )
    assert (
        await vector_session.index_dimensions(
            milvus_session, MILVUS_CAPABILITIES.max_dimensions + 1
        )
        is None
    )
    assert queried == []


def test_runtime_params_store_does_not_import_knowledge_crud() -> None:
    """验证知识库运行参数存储模块不导入 crud 以保持迁移导入链轻量。"""
    source_file = runtime_params_store.__file__
    assert source_file is not None
    tree = ast.parse(Path(source_file).read_text(encoding="utf-8"))
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module)
            imported.update(
                f"{node.module}.{alias.name}" for alias in node.names
            )
    assert not any(
        name.startswith("knowledge_server.apps.knowledge.crud")
        for name in imported
    )
    assert "knowledge_server.vector_session" in imported


def test_require_knowledge_use_singleton_is_shared_across_routers() -> None:
    """验证全部知识库与对话路由共用同一 KNOWLEDGE_USE 权限依赖实例。"""
    shared = knowledge_deps.REQUIRE_KNOWLEDGE_USE
    assert chat_deps.REQUIRE_USE is shared
    assert getattr(shared, REQUIRED_CODES_ATTR) == frozenset({KNOWLEDGE_USE})
    for annotated in (
        advance_api.UseDep,
        sessions_api.UseDep,
        bases_api.UseDep,
        capabilities_api.UseDep,
        chunks_api.UseDep,
        documents_api.UseDep,
        search_api.UseDep,
    ):
        dep = annotated.__metadata__[0].dependency
        assert dep is shared


async def test_create_and_update_session_avoid_duplicate_base_name_queries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建与更新会话范围时最多查询一次知识库名称。

    Args: monkeypatch。
    """
    base_id = uuid.uuid4()
    owner_id = uuid.uuid4()
    caller = CallerContext(
        user_id=owner_id,
        username="u1",
        role="operator",
        permissions=frozenset({KNOWLEDGE_USE}),
    )
    calls: list[list[uuid.UUID]] = []

    async def _fake_base_names(
        _session: object, ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, str]:
        """记录查询的知识库标识并返回预置名称。Args: _session, ids。"""
        calls.append(list(ids))
        return {one: f"库-{one.hex[:4]}" for one in ids if one == base_id}

    monkeypatch.setattr(
        scope_service.library_service, "base_names", _fake_base_names
    )

    class _FakeSession:
        """提供最小添加、刷新与加锁查询的模拟数据库会话。"""

        def __init__(self) -> None:
            """初始化已保存的会话映射。"""
            self.rows: dict[uuid.UUID, ChatSession] = {}

        def add(self, row: ChatSession) -> None:
            """保存新建会话对象并补齐默认字段。Args: row。"""
            if row.id is None:
                row.id = uuid.uuid4()
            if row.row_version is None:
                row.row_version = 1
            if row.is_archived is None:
                row.is_archived = False
            if row.created_at is None:
                row.created_at = utcnow()
            if row.updated_at is None:
                row.updated_at = utcnow()
            self.rows[row.id] = row

        async def flush(self) -> None:
            """模拟刷新当前会话。"""

        async def get(
            self, _model: object, identity: uuid.UUID, **_kwargs: object
        ) -> ChatSession | None:
            """按标识读取已保存会话。Args: _model, identity, _kwargs。"""
            return self.rows.get(identity)

    db = _FakeSession()
    unscoped = await session_service.create_session(
        cast("AsyncSession", db),
        caller=caller,
        payload=ChatSessionCreateIn(title="不限库"),
    )
    assert unscoped.base_scope is None
    assert calls == []

    scoped = await session_service.create_session(
        cast("AsyncSession", db),
        caller=caller,
        payload=ChatSessionCreateIn(title="单库", base_scope_ids=[base_id]),
    )
    assert scoped.base_scope is not None
    assert [one.base_id for one in scoped.base_scope] == [base_id]
    assert len(calls) == 1

    calls.clear()
    updated_scoped = await session_service.update_session(
        cast("AsyncSession", db),
        chat_session_id=scoped.id,
        caller=caller,
        payload=ChatSessionUpdateIn(base_scope_ids=[base_id]),
    )
    assert updated_scoped.base_scope is not None
    assert len(calls) == 1

    calls.clear()
    reset_all = await session_service.update_session(
        cast("AsyncSession", db),
        chat_session_id=scoped.id,
        caller=caller,
        payload=ChatSessionUpdateIn(base_scope_ids=None),
    )
    assert reset_all.base_scope is None
    assert calls == []


async def test_request_transaction_and_paired_factory_cover_all_vector_modes(
    settings: Settings,
) -> None:
    """验证请求事务与配对会话工厂覆盖单库、分库与 Milvus 三种模式。

    Args: settings。
    """

    class _StubSession:
        """提供 info 字典的最小会话替身。"""

        def __init__(self, name: str) -> None:
            """记录会话标识并初始化上下文字典。Args: name。"""
            self.name = name
            self.info: dict[str, object] = {}

    class _StubDb:
        """按名称产出模拟会话上下文的数据库替身。"""

        def __init__(self, name: str) -> None:
            """记录数据库名称。Args: name。"""
            self._name = name

        @asynccontextmanager
        async def session(self) -> AsyncGenerator[_StubSession]:
            """产出带名称标记的模拟会话。"""
            yield _StubSession(self._name)

    rel = _StubDb("rel")
    vec = _StubDb("vec")
    single_factory = paired_session_factory(cast("Any", rel), cast("Any", rel))
    async with single_factory() as single:
        assert cast("_StubSession", single).name == "rel"

    split_factory = paired_session_factory(cast("Any", rel), cast("Any", vec))
    async with split_factory() as split:
        assert cast("_StubSession", split).name == "rel"
        bound_vec = split.info[VECTOR_SESSION_KEY]
        assert cast("_StubSession", bound_vec).name == "vec"

    milvus_stub = object()
    container = build_container(settings)
    single_container = cast(
        "Any",
        type(
            "_C",
            (),
            {
                "database": rel,
                "vector_database": vec,
                "vector_milvus_client": None,
            },
        )(),
    )
    async for session in knowledge_deps._request_transaction(single_container):
        assert VECTOR_SESSION_KEY in session.info

    milvus_container = cast(
        "Any",
        type(
            "_C",
            (),
            {
                "database": rel,
                "vector_database": None,
                "vector_milvus_client": milvus_stub,
            },
        )(),
    )
    async for session in knowledge_deps._request_transaction(milvus_container):
        assert session.info[MILVUS_CLIENT_KEY] is milvus_stub
    assert container.vector_db is container.database
