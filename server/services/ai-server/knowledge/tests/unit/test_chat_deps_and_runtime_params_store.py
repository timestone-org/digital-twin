"""验证知识库会话写门控装配与运行参数覆盖存储读写加锁契约。"""

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any, cast

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from ai_server.apps.runtime_params import store as runtime_store
from knowledge_server import runtime_params_store
from knowledge_server.apps.chat import deps as chat_deps
from knowledge_server.apps.chat.api import sessions as sessions_api
from knowledge_server.apps.chat.errors import ChatSessionNotFound
from knowledge_server.apps.chat.models import ChatSession
from knowledge_server.apps.chat.services import session_service
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.container import build_container
from knowledge_server.settings import Settings
from lib.auth import CallerContext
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
