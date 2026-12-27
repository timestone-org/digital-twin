"""客户端回执必须逐个按调用 id 结算，缺回执不能推断执行。"""

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from ai_assistant.apps.chat.api.receipts import save_receipts
from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.errors import SessionNotFound
from ai_assistant.apps.chat.models import (
    Base,
    ChatMessage,
    ChatSession,
    ChatStep,
)
from ai_assistant.apps.chat.schemas.advance import ToolResultIn
from ai_assistant.apps.chat.schemas.receipts import ReceiptsIn
from ai_assistant.apps.chat.services import advance_service, client_receipts
from ai_assistant.apps.chat.services.advance_service import (
    AdvanceDeps,
    AdvanceInput,
    ClientToolResult,
)
from lib.auth import CallerContext
from lib.errors import ValidationFailed
from llmcore.ports import ModelChoice


def _pending(call_id: str = "a", name: str = "dashboard.save") -> ChatStep:
    """构造待接收回执的客户端工具步骤。

    Args: call_id, name。
    """
    return ChatStep(
        message_id=uuid.uuid4(),
        seq=1,
        kind="client_tool",
        name=name,
        state="awaiting_client",
        input_json={"call_id": call_id, "arguments": {}},
    )


def test_each_actual_receipt_settles_its_exact_call_and_preserves_missing() -> (
    None
):
    """验证回执仅结算对应调用并保留缺失回执的步骤状态。"""
    steps = [_pending("a"), _pending("b")]
    result = ClientToolResult(call_id="b", output={"is_saved": False})
    matched = client_receipts.match_results(steps, [result])
    client_receipts.settle(matched)
    assert steps[0].state == "awaiting_client"
    assert steps[1].state == "succeeded"
    assert steps[1].output_json is not None
    assert steps[1].output_json["body"] == "is_saved: false"
    assert len(steps[1].output_json["receipt_sha256"]) == 64
    assert steps[1].ended_at is not None


def test_unknown_or_duplicate_call_rejects_before_mutation() -> None:
    """验证未知或重复的调用标识在修改状态前被拒绝。"""
    step = _pending()
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="other")]
        )
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a")] * 2
        )
    assert step.state == "awaiting_client"


def test_same_receipt_is_idempotent_but_conflicting_receipt_is_rejected() -> (
    None
):
    """验证相同回执可幂等重复提交而冲突回执会被拒绝。"""
    step = _pending()
    result = ClientToolResult(call_id="a", output="saved")
    client_receipts.settle(client_receipts.match_results([step], [result]))
    assert client_receipts.match_results([step], [result]) == []
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a", error="failed")]
        )


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("x" * 20000 + "A", "x" * 20000 + "B"),
        ("data:image/png;base64,first", "data:image/png;base64,second"),
    ],
    ids=["different-long-tail", "different-image"],
)
def test_same_preview_does_not_hide_conflicting_actual_results(
    first: str, second: str
) -> None:
    """验证预览文本相同但实际结果不同的回执会被识别为冲突。

    Args: first, second。
    """
    step = _pending()
    client_receipts.settle(
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a", output=first)]
        )
    )
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a", output=second)]
        )


def test_json_key_order_does_not_make_the_same_result_conflict() -> None:
    """验证 JSON 键顺序差异不会导致相同回执被判为冲突。"""
    step = _pending()
    client_receipts.settle(
        client_receipts.match_results(
            [step],
            [ClientToolResult(call_id="a", output={"ok": True, "count": 2})],
        )
    )
    assert (
        client_receipts.match_results(
            [step],
            [ClientToolResult(call_id="a", output={"count": 2, "ok": True})],
        )
        == []
    )


@pytest.mark.parametrize(
    "result",
    [
        ClientToolResult(call_id="a", output="data:image/png;base64,one"),
        ClientToolResult(call_id="a", output={"nested": {"b": 2, "a": 1}}),
        ClientToolResult(call_id="a", error="保存失败"),
    ],
    ids=["image", "nested-json", "error"],
)
def test_identical_full_receipt_is_idempotent(result: ClientToolResult) -> None:
    """验证完全一致的回执重复提交具备幂等性。

    Args: result。
    """
    step = _pending()
    client_receipts.settle(client_receipts.match_results([step], [result]))
    assert client_receipts.match_results([step], [result]) == []


@pytest.mark.parametrize("body", ["saved", "[图片]", "truncated preview"])
def test_settled_legacy_rows_without_fingerprint_reject_repeat(
    body: str,
) -> None:
    """验证缺少指纹的已结算历史步骤拒绝重复回执。

    Args: body。
    """
    old, pending = _pending("a"), _pending("b")
    old.state, old.output_json = "succeeded", {"body": body}
    with pytest.raises(ValidationFailed, match="不要重新执行"):
        client_receipts.match_results(
            [old, pending],
            [
                ClientToolResult(call_id="b", output="new"),
                ClientToolResult(call_id="a", output=body),
            ],
        )
    assert pending.state == "awaiting_client"
    assert old.output_json == {"body": body}


def test_fingerprint_distinguishes_output_type_and_error_payload() -> None:
    """验证回执指纹区分输出类型差异与错误载荷差异。"""
    step = _pending()
    client_receipts.settle(
        [(step, ClientToolResult(call_id="a", output={"ok": True}))]
    )
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a", output='{"ok": true}')]
        )
    failed = _pending("f")
    client_receipts.settle(
        [(failed, ClientToolResult(call_id="f", error="failed", output=1))]
    )
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [failed], [ClientToolResult(call_id="f", error="failed", output=2)]
        )


def test_error_ask_cancel_and_image_are_truthful_without_image_storage() -> (
    None
):
    """验证错误、取消与图片回执状态准确且不落盘图片原文。"""
    steps = [_pending("a"), _pending("b", "user.ask"), _pending("c")]
    results = [
        ClientToolResult(call_id="a", error="保存失败"),
        ClientToolResult(call_id="b", output={"is_cancelled": True}),
        ClientToolResult(call_id="c", output="data:image/png;base64,large"),
    ]
    client_receipts.settle(client_receipts.match_results(steps, results))
    assert [step.state for step in steps] == ["failed", "aborted", "succeeded"]
    assert steps[0].error == "保存失败"
    assert steps[2].output_json is not None
    assert steps[2].output_json["body"] == "[图片]"
    assert len(steps[2].output_json["receipt_sha256"]) == 64


def test_legacy_batch_expands_all_calls_without_losing_arguments() -> None:
    """验证旧版批量调用步骤展开时保留全部调用与参数。"""
    step = _pending()
    step.input_json = {
        "calls": [
            {"call_id": "a", "name": "dashboard.save", "arguments": {}},
            {
                "call_id": "b",
                "name": "dashboard.capture",
                "arguments": {"scale": 2},
            },
        ]
    }
    added = client_receipts.expand_legacy([step])
    assert len(added) == 1
    assert added[0].message_id == step.message_id
    assert added[0].seq == 2
    assert added[0].name == "dashboard.capture"
    assert added[0].input_json == {"call_id": "b", "arguments": {"scale": 2}}
    assert step.input_json == {"call_id": "a", "arguments": {}}


def test_ambiguous_historical_ids_reject_without_settling_either() -> None:
    """验证历史重复调用标识冲突时拒绝结算且保持原状。"""
    old, pending = _pending("salvaged-1"), _pending("salvaged-1")
    old.state = "succeeded"
    old.output_json = {"body": "previous real result"}
    result = ClientToolResult(call_id="salvaged-1", output="new real result")
    with pytest.raises(ValidationFailed, match="不唯一"):
        client_receipts.match_results([old, pending], [result])
    assert old.output_json == {"body": "previous real result"}
    assert old.state == "succeeded"
    assert pending.state == "awaiting_client"


@asynccontextmanager
async def _sqlite_chat_sessions() -> (
    AsyncGenerator[async_sessionmaker[AsyncSession]]
):
    """创建包含会话、消息与步骤表的内存 SQLite 异步会话工厂。"""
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


async def _seed_pending_call(
    session: AsyncSession, owner_id: uuid.UUID, call_id: str = "call-1"
) -> uuid.UUID:
    """在内存数据库中写入一条含待回执调用的测试会话。

    Args: session, owner_id, call_id。
    """
    chat_session = ChatSession(
        user_id=owner_id,
        title="回执测试",
        surface_kind="dashboard-editor",
    )
    session.add(chat_session)
    await session.flush()
    assistant_msg = ChatMessage(
        session_id=chat_session.id,
        seq=1,
        role="assistant",
        content_json={
            "text": "",
            "tool_calls": [
                {
                    "id": call_id,
                    "name": "dashboard.save",
                    "args": {},
                }
            ],
        },
    )
    session.add(assistant_msg)
    await session.flush()
    session.add(
        ChatStep(
            message_id=assistant_msg.id,
            seq=1,
            kind="client_tool",
            name="dashboard.save",
            state="awaiting_client",
            input_json={"call_id": call_id, "arguments": {}},
        )
    )
    await session.commit()
    return chat_session.id


async def test_record_with_messages_hashes_once_and_honors_lock_flag(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证记录回执时复用已结算摘要仅算一次指纹并按锁标志跳过重复加锁。

    Args: monkeypatch。
    """
    owner_id = uuid.uuid4()
    fingerprints = 0
    locks = 0
    original_fingerprint = client_receipts._fingerprint
    original_lock = session_crud.lock_session

    def _counting_fingerprint(result: ClientToolResult) -> str:
        """统计指纹计算次数并委托底层函数。Args: result。"""
        nonlocal fingerprints
        fingerprints += 1
        return original_fingerprint(result)

    async def _counting_lock(
        session: AsyncSession, chat_session_id: uuid.UUID
    ) -> ChatSession | None:
        """统计会话加锁次数并委托底层函数。Args: session, chat_session_id。"""
        nonlocal locks
        locks += 1
        return await original_lock(session, chat_session_id)

    monkeypatch.setattr(client_receipts, "_fingerprint", _counting_fingerprint)
    monkeypatch.setattr(session_crud, "lock_session", _counting_lock)

    async with _sqlite_chat_sessions() as maker, maker() as session:
        session_id = await _seed_pending_call(session, owner_id, "c1")
        accepted, messages = await client_receipts.record_with_messages(
            session,
            session_id,
            [ClientToolResult(call_id="c1", output={"ok": True})],
        )
        assert accepted == ["c1"]
        assert fingerprints == 1
        assert locks == 1
        assert len(messages) == 2
        assert messages[-1].seq == 2
        assert messages[-1].content_json == {
            "tool_call_id": "c1",
            "text": "ok: true",
        }
        replayed = await client_receipts.record(
            session,
            session_id,
            [ClientToolResult(call_id="c1", output={"ok": True})],
            is_locked=True,
        )
        assert replayed == ["c1"]
        assert locks == 1


async def test_advance_opened_reuses_recorded_messages_without_second_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证推进开场在记录回执后复用消息列表而不二次查询历史。

    Args: monkeypatch。
    """
    owner_id = uuid.uuid4()
    reads = 0
    original_messages_of = session_crud.messages_of

    async def _counting_messages_of(
        session: AsyncSession, chat_session_id: uuid.UUID
    ) -> list[ChatMessage]:
        """统计历史消息查询次数并委托底层函数。

        Args: session, chat_session_id。
        """
        nonlocal reads
        reads += 1
        return await original_messages_of(session, chat_session_id)

    async def _no_summary(*_args: object, **_kwargs: object) -> None:
        """跳过摘要模型调用。Args: _args, _kwargs。"""
        del _args, _kwargs

    monkeypatch.setattr(session_crud, "messages_of", _counting_messages_of)
    monkeypatch.setattr(advance_service, "_summary_of", _no_summary)

    async with _sqlite_chat_sessions() as maker:
        async with maker() as seed_session:
            session_id = await _seed_pending_call(seed_session, owner_id, "c2")

        @asynccontextmanager
        async def _opened_sessions() -> AsyncGenerator[AsyncSession]:
            """提供自动提交的异步会话上下文。"""
            async with maker() as db:
                yield db
                await db.commit()

        deps = AdvanceDeps(
            sessions=_opened_sessions,
            model=cast("Any", object()),
            server_tools=cast("Any", lambda _n, _a: None),
            summarizer=cast("Any", lambda _p: None),
        )
        payload = AdvanceInput(
            surface_kind="dashboard-editor",
            tool_results=[ClientToolResult(call_id="c2", output="saved")],
        )
        messages, choice, _request = await advance_service._opened(
            deps, session_id, payload, ()
        )
        assert reads == 1
        assert choice == ModelChoice(kind="chat", profile="default")
        assert any(
            getattr(one, "tool_call_id", None) == "c2" for one in messages
        )


async def test_save_receipts_route_locks_once_and_enforces_ownership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证回执端点单次锁行校验归属并向记录服务传递已锁标志。

    Args: monkeypatch。
    """
    owner_id = uuid.uuid4()
    locks = 0
    original_lock = session_crud.lock_session

    async def _counting_lock(
        session: AsyncSession, chat_session_id: uuid.UUID
    ) -> ChatSession | None:
        """统计会话加锁次数并委托底层函数。Args: session, chat_session_id。"""
        nonlocal locks
        locks += 1
        return await original_lock(session, chat_session_id)

    monkeypatch.setattr(session_crud, "lock_session", _counting_lock)

    async with _sqlite_chat_sessions() as maker, maker() as session:
        session_id = await _seed_pending_call(session, owner_id, "c3")
        owner = CallerContext(
            owner_id, "owner", "user", frozenset({ASSISTANT_USE})
        )
        stranger = CallerContext(
            uuid.uuid4(), "other", "user", frozenset({ASSISTANT_USE})
        )
        payload = ReceiptsIn(
            tool_results=[ToolResultIn(call_id="c3", output="done")]
        )
        with pytest.raises(SessionNotFound):
            await save_receipts(session_id, payload, session, stranger)
        locks = 0
        response = await save_receipts(session_id, payload, session, owner)
        assert response.data is not None
        assert response.data.accepted_call_ids == ["c3"]
        assert locks == 1
