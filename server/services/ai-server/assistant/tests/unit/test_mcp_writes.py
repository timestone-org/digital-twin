"""验证 MCP 写操作短事务合并、单次锁行、回执追加与删除守卫契约。"""

import json
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.crud import mcp_writes as write_crud
from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.errors import SessionNotFound
from ai_assistant.apps.chat.models import (
    Base,
    ChatMessage,
    ChatSession,
    ChatStep,
)
from ai_assistant.apps.chat.schemas.mcp_writes import McpWriteDecisionIn
from ai_assistant.apps.chat.services import session_service
from ai_assistant.apps.chat.services.mcp_writes import (
    McpWriteDeps,
    McpWriteService,
)
from ai_assistant.settings import Settings
from ai_assistant.upstream.mcp import McpToolInfo
from lib.auth import (
    CallerContext,
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
)
from lib.errors import Conflict, PermissionDenied

TOOL_NAME = "mcp.demo.rename"  # 示例 MCP 写工具规范名
FIXED_NOW = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)  # 固定测试时钟
WRITE_CODES = frozenset(  # 完整写操作所需权限集合
    {ASSISTANT_USE, "dashboard:view", "dashboard:edit"}
)


def _signed_headers(
    secret: str, user_id: uuid.UUID, codes: frozenset[str]
) -> dict[str, str]:
    """为指定用户与权限构造边缘签名身份头。

    Args: secret, user_id, codes。
    """
    encoded_role = encode_identity("admin")
    permissions = encode_permissions(sorted(codes))
    expires_at = int(FIXED_NOW.timestamp()) + 900
    context = SignedContext(
        user_id=str(user_id),
        role=encoded_role,
        permissions_b64=permissions,
        expires_at=expires_at,
    )
    return {
        "X-Auth-User-Id": str(user_id),
        "X-Auth-Username": encode_identity("tester"),
        "X-Auth-Role": encoded_role,
        "X-Auth-Permissions": permissions,
        "X-Auth-Exp": str(expires_at),
        "X-Auth-Sig": sign_context(secret, context),
    }


@dataclass
class _StubExternal:
    """记录外部鉴权、目录与平台校验调用次数的替身集合。"""

    secret: str
    owner_id: uuid.UUID
    codes: frozenset[str] = WRITE_CODES
    reissues: int = 0
    target_checks: int = 0
    dispatches: list[tuple[str, str, dict[str, Any]]] = field(
        default_factory=list
    )

    async def reissue_headers(self, user_id: str) -> dict[str, str]:
        """续签指定用户的签名身份头并计数。Args: user_id。"""
        assert user_id == str(self.owner_id)
        self.reissues += 1
        return _signed_headers(self.secret, self.owner_id, self.codes)

    async def refresh_server(self, _server: str) -> None:
        """忽略测试环境下的目录刷新。Args: _server。"""

    def find(self, server: str, tool: str) -> McpToolInfo:
        """返回固定 MCP 写工具元信息。Args: server, tool。"""
        return McpToolInfo(
            server=server,
            tool=tool,
            description="更新大屏名称",
            input_schema={"type": "object"},
            has_read_only_hint=False,
        )

    async def call(
        self, server: str, tool: str, arguments: dict[str, Any]
    ) -> dict[str, object]:
        """记录写工具派发并返回模拟成功结果。Args: server, tool, arguments。"""
        self.dispatches.append((server, tool, dict(arguments)))
        return {"ok": True}

    async def read_mcp_target(
        self, _headers: dict[str, str], _kind: str, _target_id: str
    ) -> dict[str, object]:
        """记录写目标核验并返回模拟资源。Args: _headers, _kind, _target_id。"""
        self.target_checks += 1
        return {"id": _target_id}


@asynccontextmanager
async def _sqlite_db() -> AsyncGenerator[async_sessionmaker[AsyncSession]]:
    """创建包含助手会话、消息与步骤表的内存 SQLite 异步会话工厂。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    tables = [
        table
        for table in Base.metadata.sorted_tables
        if table.name in {"chat_sessions", "chat_messages", "chat_steps"}
    ]
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: Base.metadata.create_all(
                bind=sync_conn.execution_options(
                    schema_translate_map={"assistant": None}
                ),
                tables=tables,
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


def _configured_settings(settings: Settings) -> Settings:
    """构造启用示例 MCP 写工具白名单与授权策略的配置。Args: settings。"""
    policy = {
        "required_codes": ["dashboard:view", "dashboard:edit"],
        "target_parameter": "dashboard_id",
        "impact": "修改大屏标题",
    }
    return settings.model_copy(
        update={
            "mcp_write_allowed": json.dumps([TOOL_NAME]),
            "mcp_write_policies": json.dumps({TOOL_NAME: policy}),
        }
    )


async def _seed_mcp_step(
    maker: async_sessionmaker[AsyncSession],
    owner_id: uuid.UUID,
    *,
    is_archived: bool = False,
    protocol: int = 1,
    state: str = "awaiting_client",
) -> tuple[uuid.UUID, uuid.UUID]:
    """在内存库中写入包含单个 MCP 写步骤的会话。

    Args: maker, owner_id, is_archived, protocol, state。
    """
    target_id = str(uuid.uuid4())
    async with maker() as session:
        chat_session = ChatSession(
            user_id=owner_id,
            title="写确认测试",
            surface_kind="dashboard-editor",
            is_archived=is_archived,
        )
        session.add(chat_session)
        await session.flush()
        message = ChatMessage(
            session_id=chat_session.id,
            seq=1,
            role="assistant",
            content_json={"text": ""},
        )
        session.add(message)
        await session.flush()
        step = ChatStep(
            message_id=message.id,
            seq=1,
            kind="client_tool",
            name=TOOL_NAME,
            state=state,
            input_json={
                "call_id": "write-1",
                "arguments": {"dashboard_id": target_id},
                "_mcp_confirmation_protocol": protocol,
            },
        )
        session.add(step)
        await session.commit()
        return chat_session.id, step.id


def _build_service(
    maker: async_sessionmaker[AsyncSession],
    settings: Settings,
    external: _StubExternal,
    tx_counter: list[int],
) -> McpWriteService:
    """装配带事务计数器的 MCP 写操作服务。

    Args: maker, settings, external, tx_counter。
    """

    @asynccontextmanager
    async def _sessions() -> AsyncGenerator[AsyncSession]:
        """统计短事务开启次数并在退出时提交或回滚。"""
        tx_counter[0] += 1
        async with maker() as db:
            try:
                yield db
            except Exception:
                await db.rollback()
                raise
            else:
                await db.commit()

    deps = McpWriteDeps(
        sessions=_sessions,
        settings=settings,
        auth=cast("Any", external),
        catalog=cast("Any", external),
        platform=cast("Any", external),
    )
    return McpWriteService(
        deps,
        clock=lambda: FIXED_NOW,
        ticket_source=lambda: "ticket-fixed-" + "0" * 24,
    )


async def test_lock_owner_and_append_receipt_use_direct_queries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证锁会话归属检查与追加回执不依赖全量历史消息加载。

    Args: monkeypatch。
    """
    owner_id = uuid.uuid4()
    async with _sqlite_db() as maker, maker() as session:
        chat_session = ChatSession(
            user_id=owner_id,
            title="空会话",
            surface_kind="dashboard-editor",
        )
        session.add(chat_session)
        await session.commit()
        found = await write_crud.lock_owner(session, chat_session.id, owner_id)
        assert found.id == chat_session.id
        with pytest.raises(SessionNotFound):
            await write_crud.lock_owner(session, chat_session.id, uuid.uuid4())

        async def _forbid_messages_of(
            *_args: object, **_kwargs: object
        ) -> list[ChatMessage]:
            """禁止回执追加读取全量历史消息。Args: _args, _kwargs。"""
            raise AssertionError("append_receipt must not load all messages")

        monkeypatch.setattr(session_crud, "messages_of", _forbid_messages_of)
        await write_crud.append_receipt(
            session, chat_session.id, {"tool_call_id": "a", "text": "first"}
        )
        await session.flush()
        await write_crud.append_receipt(
            session, chat_session.id, {"tool_call_id": "b", "text": "second"}
        )
        await session.commit()
        seqs = list(
            (
                await session.scalars(
                    select(ChatMessage.seq)
                    .where(ChatMessage.session_id == chat_session.id)
                    .order_by(ChatMessage.seq.asc())
                )
            ).all()
        )
        assert seqs == [1, 2]


async def test_decide_cancel_completes_in_single_transaction_without_io(
    settings: Settings,
) -> None:
    """验证取消待确认写操作在单次短事务内落库且零外部调用。

    Args: settings。
    """
    owner_id = uuid.uuid4()
    caller = CallerContext(owner_id, "tester", "admin", WRITE_CODES)
    configured = _configured_settings(settings)
    secret = configured.edge_signing_secret.get_secret_value()
    external = _StubExternal(secret=secret, owner_id=owner_id)
    tx_counter = [0]

    async with _sqlite_db() as maker:
        session_id, step_id = await _seed_mcp_step(maker, owner_id)
        service = _build_service(maker, configured, external, tx_counter)
        prepared = await service.prepare(session_id, "write-1", caller)
        external.reissues = 0
        external.target_checks = 0
        tx_counter[0] = 0

        cancelled = await service.decide(
            session_id,
            "write-1",
            caller,
            McpWriteDecisionIn(ticket=prepared.ticket, confirm=False),
        )
        assert tx_counter[0] == 1
        assert external.reissues == 0
        assert external.target_checks == 0
        assert external.dispatches == []
        assert cancelled.output == {"is_cancelled": True}
        async with maker() as verify_session:
            step = await verify_session.get(ChatStep, step_id)
            assert step is not None
            assert step.state == "aborted"
            assert step.input_json is not None
            assert step.input_json["_mcp_write_grant"]["state"] == "consumed"


async def test_decide_confirm_keeps_double_reissue_and_uses_three_transactions(
    settings: Settings,
) -> None:
    """验证确认写操作合并初检事务并保留目标校验前后的双次续签守卫。

    Args: settings。
    """
    owner_id = uuid.uuid4()
    caller = CallerContext(owner_id, "tester", "admin", WRITE_CODES)
    configured = _configured_settings(settings)
    secret = configured.edge_signing_secret.get_secret_value()
    external = _StubExternal(secret=secret, owner_id=owner_id)
    tx_counter = [0]

    async with _sqlite_db() as maker:
        session_id, step_id = await _seed_mcp_step(maker, owner_id)
        service = _build_service(maker, configured, external, tx_counter)
        captured = await service._capture(session_id, "write-1", caller)
        assert captured.step_id == step_id
        prepared = await service.prepare(session_id, "write-1", caller)
        external.reissues = 0
        external.target_checks = 0
        tx_counter[0] = 0

        result = await service.decide(
            session_id,
            "write-1",
            caller,
            McpWriteDecisionIn(ticket=prepared.ticket, confirm=True),
        )
        assert tx_counter[0] == 3
        assert external.reissues == 2
        assert external.target_checks == 1
        assert len(external.dispatches) == 1
        assert result.output == {"ok": True}
        async with maker() as verify_session:
            step = await verify_session.get(ChatStep, step_id)
            assert step is not None
            assert step.state == "succeeded"


async def test_decide_rejects_archived_old_protocol_tampered_and_revoked_writes(
    settings: Settings,
) -> None:
    """验证归档会话、旧版协议、调用篡改与权限撤销均拒绝派发写操作。

    Args: settings。
    """
    owner_id = uuid.uuid4()
    caller = CallerContext(owner_id, "tester", "admin", WRITE_CODES)
    configured = _configured_settings(settings)
    secret = configured.edge_signing_secret.get_secret_value()

    async with _sqlite_db() as maker:
        archived_id, _ = await _seed_mcp_step(maker, owner_id, is_archived=True)
        old_proto_id, _ = await _seed_mcp_step(maker, owner_id, protocol=0)
        tampered_id, tampered_step = await _seed_mcp_step(maker, owner_id)
        revoked_id, revoked_step = await _seed_mcp_step(maker, owner_id)
        external = _StubExternal(secret=secret, owner_id=owner_id)
        service = _build_service(maker, configured, external, [0])

        with pytest.raises(Conflict, match="归档"):
            await service.decide(
                archived_id,
                "write-1",
                caller,
                McpWriteDecisionIn(ticket="t" * 32, confirm=False),
            )
        with pytest.raises(Conflict, match="旧版"):
            await service.decide(
                old_proto_id,
                "write-1",
                caller,
                McpWriteDecisionIn(ticket="t" * 32, confirm=False),
            )

        tampered_prepared = await service.prepare(
            tampered_id, "write-1", caller
        )
        async with maker() as db:
            step = await db.get(ChatStep, tampered_step)
            assert step is not None
            assert step.input_json is not None
            grant = dict(step.input_json["_mcp_write_grant"])
            grant["call_binding"] = "mismatched"
            step.input_json = {**step.input_json, "_mcp_write_grant": grant}
            await db.commit()
        with pytest.raises(Conflict, match="已改变"):
            await service.decide(
                tampered_id,
                "write-1",
                caller,
                McpWriteDecisionIn(
                    ticket=tampered_prepared.ticket, confirm=True
                ),
            )

        revoked_prepared = await service.prepare(revoked_id, "write-1", caller)
        external.codes = frozenset({ASSISTANT_USE})
        with pytest.raises(PermissionDenied):
            await service.decide(
                revoked_id,
                "write-1",
                caller,
                McpWriteDecisionIn(
                    ticket=revoked_prepared.ticket, confirm=True
                ),
            )
        async with maker() as db:
            step = await db.get(ChatStep, revoked_step)
            assert step is not None
            assert step.state == "failed"


async def test_delete_session_locks_once_and_blocks_running_mcp_write() -> None:
    """验证删除会话单次锁行核验归属并拒绝删除执行中的写操作会话。"""
    owner_id = uuid.uuid4()
    caller = CallerContext(owner_id, "tester", "admin", WRITE_CODES)
    stranger = CallerContext(uuid.uuid4(), "other", "user", WRITE_CODES)

    async with _sqlite_db() as maker:
        running_id, _ = await _seed_mcp_step(maker, owner_id, state="running")
        idle_id, _ = await _seed_mcp_step(maker, owner_id, state="succeeded")
        async with maker() as session:
            with pytest.raises(SessionNotFound):
                await session_service.delete_session(
                    session, chat_session_id=idle_id, caller=stranger
                )
            with pytest.raises(Conflict, match="正在执行"):
                await session_service.delete_session(
                    session, chat_session_id=running_id, caller=caller
                )
            await session_service.delete_session(
                session, chat_session_id=idle_id, caller=caller
            )
            await session.commit()
        async with maker() as verify_session:
            assert await verify_session.get(ChatSession, idle_id) is None
