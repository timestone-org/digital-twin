"""验证请求级写入门禁在事务提交后重放及幂等键校验契约。"""

import uuid

import pytest
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import after_commit
from lib.errors import ValidationFailed
from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache
from lib.web.write_gate import WriteGate, get_idempotency_key


class Receipt(BaseModel):
    """表示写入门禁返回的测试回执模型。"""

    sequence: int


@pytest.mark.parametrize("key", [None, "k1"])
async def test_only_keyed_writes_commit_before_replay(key: str | None) -> None:
    """验证仅携带幂等键的写入会提交事务并支持重放。

    Args: key。
    """
    caller = CallerContext(uuid.UUID(int=1), "reader", "user")
    store = IdempotencyStore(cache=InMemoryCache(), namespace="unit")
    events: list[str] = []
    async with AsyncSession() as session:
        gate = WriteGate(store, key, caller, receipt_session=session)

        async def committed() -> None:
            """记录事务提交后回调事件。"""
            events.append("committed")

        async def action() -> Receipt:
            """记录写入操作并返回当前序号回执。"""
            events.append("write")
            return Receipt(sequence=len(events))

        await session.begin()
        after_commit(session, committed)
        first = await gate.run_once(
            endpoint="new", model=Receipt, action=action
        )
        second = await gate.run_once(
            endpoint="new", model=Receipt, action=action
        )
        if key is None:
            assert events == ["write", "write"]
            assert first != second
            assert session.in_transaction()
        else:
            assert events == ["write", "committed"]
            assert first == second
            assert not session.in_transaction()


async def test_idempotency_also_works_without_a_request_transaction() -> None:
    """验证未传入请求事务时幂等门禁仍可避免重复执行。"""
    gate = WriteGate(
        IdempotencyStore(cache=InMemoryCache(), namespace="unit"),
        "key",
        CallerContext(uuid.UUID(int=1), "user", "role"),
    )
    events: list[str] = []

    async def action() -> Receipt:
        """记录单次执行事件并返回固定回执。"""
        events.append("once")
        return Receipt(sequence=1)

    for _ in range(2):
        assert await gate.run_once(
            endpoint="new", model=Receipt, action=action
        ) == Receipt(sequence=1)
    assert events == ["once"]


async def test_write_gate_rejects_blank_idempotency_key() -> None:
    """验证空白幂等键会被拒绝且不执行写入动作或提交事务。"""
    caller = CallerContext(uuid.UUID(int=1), "user", "role")
    store = IdempotencyStore.for_database_writes(InMemoryCache(), "unit")
    calls: list[int] = []

    async def action() -> Receipt:
        """记录被调用次数并返回固定回执。"""
        calls.append(1)
        return Receipt(sequence=1)

    async with AsyncSession() as session:
        await session.begin()
        gate = WriteGate(store, "   ", caller, receipt_session=session)
        with pytest.raises(ValidationFailed):
            await gate.run_once(endpoint="new", model=Receipt, action=action)
        assert calls == []
        assert session.in_transaction()


async def test_write_gate_reuses_full_window_store() -> None:
    """验证已配置完整查重窗口的幂等存储配合事务提交仍正常重放。"""
    caller = CallerContext(uuid.UUID(int=1), "reader", "user")
    store = IdempotencyStore.for_database_writes(InMemoryCache(), "unit")
    calls: list[int] = []

    async def action() -> Receipt:
        """记录写入调用次数并返回回执。"""
        calls.append(1)
        return Receipt(sequence=len(calls))

    async with AsyncSession() as session:
        gate = WriteGate(store, "k-full", caller, receipt_session=session)
        await session.begin()
        first = await gate.run_once(
            endpoint="full", model=Receipt, action=action
        )
        second = await gate.run_once(
            endpoint="full", model=Receipt, action=action
        )
        assert first == second == Receipt(sequence=1)
        assert calls == [1]
        assert not session.in_transaction()


def test_get_idempotency_key_normalizes_and_rejects_invalid_headers() -> None:
    """验证共享幂等键依赖会规整空白、透传空值并拒绝非法键。"""
    assert get_idempotency_key(None) is None
    assert get_idempotency_key("  key-123  ") == "key-123"
    with pytest.raises(ValidationFailed):
        get_idempotency_key("   ")
