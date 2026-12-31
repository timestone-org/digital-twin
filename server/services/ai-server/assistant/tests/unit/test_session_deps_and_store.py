"""验证会话写门控、权限依赖单例、惰性默认模型加载与运行参数覆盖存储契约。"""

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Annotated, Any, cast, get_args

import pytest
from fastapi import Response
from sqlalchemy import text
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from ai_assistant import runtime_params_store
from ai_assistant.apps.chat import deps as chat_deps
from ai_assistant.apps.chat.api import advance as advance_api
from ai_assistant.apps.chat.api import sessions as sessions_api
from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.models import Base as ChatBase
from ai_assistant.apps.chat.models import ChatSession
from ai_assistant.apps.chat.schemas import SessionCreateIn, SessionUpdateIn
from ai_assistant.apps.chat.services import model_profiles, session_service
from ai_assistant.apps.chat.services.model_profiles import ModelDefaults
from ai_assistant.container import build_container
from ai_assistant.settings import Settings
from ai_server.apps.runtime_params import store as runtime_store
from lib.auth import CallerContext
from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache
from lib.web.authdeps import REQUIRED_CODES_ATTR
from lib.web.write_gate import WriteGate


@asynccontextmanager
async def _sqlite_sessions() -> (
    AsyncGenerator[async_sessionmaker[AsyncSession]]
):
    """创建包含会话与助手运行参数表的内存 SQLite 异步会话工厂。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    chat_tables = [
        table
        for table in ChatBase.metadata.sorted_tables
        if table.name == "chat_sessions"
    ]
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: ChatBase.metadata.create_all(
                bind=sync_conn.execution_options(
                    schema_translate_map={"assistant": None}
                ),
                tables=chat_tables,
            )
        )
        await conn.execute(
            text(
                "CREATE TABLE assistant_runtime_param_changes ("
                "revision INTEGER PRIMARY KEY AUTOINCREMENT, "
                "overrides JSON NOT NULL, "
                "actor_id TEXT NOT NULL, "
                "created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)"
            )
        )
    maker = async_sessionmaker(
        engine.execution_options(schema_translate_map={"assistant": None}),
        expire_on_commit=False,
    )
    try:
        yield maker
    finally:
        await engine.dispose()


def _dep_callable(annotated_type: Any) -> object:
    """提取 Annotated 依赖类型中的 FastAPI Depends 目标对象。

    Args: annotated_type。
    """
    _base, dependency = get_args(annotated_type)
    return dependency.dependency


def test_require_use_is_shared_between_advance_route_and_chat_deps() -> None:
    """验证推进路由与依赖函数共用同一权限校验单例并保留所需权限码。"""
    assert _dep_callable(advance_api.UseDep) is chat_deps.REQUIRE_USE
    assert getattr(chat_deps.REQUIRE_USE, REQUIRED_CODES_ATTR) == frozenset(
        {ASSISTANT_USE}
    )


async def test_write_gate_and_deferred_defaults_skip_probe_on_replay(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证新建会话通过 WriteGate 提交并在幂等重放时跳过默认模型探测。

    Args: settings, monkeypatch。
    """
    container = build_container(settings)
    caller = CallerContext(
        uuid.uuid4(), "tester", "admin", frozenset({ASSISTANT_USE})
    )
    probe_calls = 0

    async def _fake_defaults(
        _models: object, _logins: object, *, effort: str
    ) -> ModelDefaults:
        """统计默认模型计算调用次数并返回固定配置。

        Args: _models, _logins, effort。
        """
        nonlocal probe_calls
        probe_calls += 1
        return ModelDefaults(profile="default", effort=effort)

    monkeypatch.setattr(model_profiles, "defaults_of", _fake_defaults)
    loader = chat_deps.get_model_defaults(container)
    assert probe_calls == 0

    async with _sqlite_sessions() as maker:
        store = IdempotencyStore.for_database_writes(
            InMemoryCache(), "assistant-unit"
        )
        payload = SessionCreateIn(
            title="幂等测试", surface_kind="dashboard-editor"
        )
        async with maker() as first_session:
            gate = chat_deps.get_write_context(
                container, caller, "idem-key-1", first_session
            )
            assert isinstance(gate, WriteGate)
            assert gate.receipt_session is first_session
            first_gate = WriteGate(
                idempotency=store,
                idempotency_key="idem-key-1",
                caller=caller,
                receipt_session=first_session,
            )
            first = await sessions_api.create_session(
                payload, first_session, Response(), first_gate, loader
            )
        async with maker() as second_session:
            second_gate = WriteGate(
                idempotency=store,
                idempotency_key="idem-key-1",
                caller=caller,
                receipt_session=second_session,
            )
            second = await sessions_api.create_session(
                payload, second_session, Response(), second_gate, loader
            )
        assert probe_calls == 1
        assert first.data is not None
        assert second.data is not None
        assert first.data.id == second.data.id


async def test_assistant_runtime_params_store_reads_appends_and_locks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证助手运行参数覆盖存储支持读写及按方言执行事务加锁。

    Args: monkeypatch。
    """
    async with _sqlite_sessions() as maker:
        async with maker() as session:
            assert await runtime_params_store.read_overrides(session) == {}
            assert (
                await runtime_params_store.read_overrides(
                    session, should_lock=True
                )
                == {}
            )
            await runtime_params_store.append_overrides(
                session, {"model_timeout_s": {"value": 90.0}}, "actor-1"
            )
            await session.commit()
        async with maker() as session:
            loaded = await runtime_params_store.read_overrides(session)
            assert loaded == {"model_timeout_s": {"value": 90.0}}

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
            return {"k": "v"}

    monkeypatch.setattr(
        runtime_store, "dialect_name_of", lambda _session: "postgresql"
    )
    pg_result = await runtime_params_store.read_overrides(
        cast("Annotated[AsyncSession, object]", _PgSession()), should_lock=True
    )
    assert pg_result == {"k": "v"}
    assert len(executed) == 1
    assert "pg_advisory_xact_lock" in executed[0][0]
    assert executed[0][1] == {"ns": runtime_store.LOCK_NAMESPACE, "key": 1}


async def test_update_session_locks_row_for_update_before_applying_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更新会话时使用行锁读取并递增版本号，且不走无锁查询。

    Args: monkeypatch。
    """
    caller = CallerContext(
        uuid.uuid4(), "tester", "admin", frozenset({ASSISTANT_USE})
    )
    lock_calls: list[uuid.UUID] = []
    original_lock = session_crud.lock_session

    async def _recording_lock(
        session: AsyncSession, chat_session_id: uuid.UUID
    ) -> ChatSession | None:
        """记录行锁调用并委托原方法读取会话。Args: session, chat_session_id。"""
        lock_calls.append(chat_session_id)
        return await original_lock(session, chat_session_id)

    async def _forbid_unlocked_get(*_args: object, **_kwargs: object) -> None:
        """禁止更新路径调用无锁查询。Args: _args, _kwargs。"""
        raise AssertionError("update_session must lock row with FOR UPDATE")

    monkeypatch.setattr(session_crud, "lock_session", _recording_lock)
    monkeypatch.setattr(session_crud, "get", _forbid_unlocked_get)

    async with _sqlite_sessions() as maker:
        async with maker() as session:
            created = await session_service.create_session(
                session,
                caller=caller,
                payload=SessionCreateIn(
                    title="原标题", surface_kind="dashboard-editor"
                ),
                defaults=ModelDefaults(profile="default", effort="medium"),
            )
            await session.commit()

        async with maker() as session:
            updated = await session_service.update_session(
                session,
                chat_session_id=created.id,
                caller=caller,
                payload=SessionUpdateIn(title="新标题", is_archived=True),
                known_profiles=("default",),
            )
            await session.commit()

    assert lock_calls == [created.id]
    assert updated.title == "新标题"
    assert updated.is_archived is True
    assert updated.row_version == created.row_version + 1


async def test_lock_session_compiles_for_update_clause() -> None:
    """验证会话行锁查询在 PostgreSQL 方言下生成 FOR UPDATE 子句。"""
    captured: list[Any] = []

    class _FakeResult:
        """返回空会话结果的查询替身。"""

        def scalar_one_or_none(self) -> None:
            """返回空记录。"""
            return

    class _FakeSession:
        """记录执行语句的异步会话替身。"""

        async def execute(self, statement: Any) -> _FakeResult:
            """记录语句并返回结果替身。Args: statement。"""
            captured.append(statement)
            return _FakeResult()

    got = await session_crud.lock_session(
        cast("AsyncSession", _FakeSession()), uuid.uuid4()
    )
    assert got is None
    compiled = str(captured[0].compile(dialect=postgresql.dialect())).upper()
    assert "FOR UPDATE" in compiled
