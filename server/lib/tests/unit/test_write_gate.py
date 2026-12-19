"""请求级写入在确认事务后才能重放。"""

import uuid

import pytest
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import after_commit
from lib.errors import ValidationFailed
from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache
from lib.web.write_gate import WriteGate


class Receipt(BaseModel):
    sequence: int


@pytest.mark.parametrize("key", [None, "k1"])
async def test_only_keyed_writes_commit_before_replay(key: str | None) -> None:
    caller = CallerContext(uuid.UUID(int=1), "reader", "user")
    store = IdempotencyStore(cache=InMemoryCache(), namespace="unit")
    events: list[str] = []
    async with AsyncSession() as session:
        gate = WriteGate(store, key, caller, receipt_session=session)

        async def committed() -> None:
            events.append("committed")

        async def action() -> Receipt:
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
    gate = WriteGate(
        IdempotencyStore(cache=InMemoryCache(), namespace="unit"),
        "key",
        CallerContext(uuid.UUID(int=1), "user", "role"),
    )
    events: list[str] = []

    async def action() -> Receipt:
        events.append("once")
        return Receipt(sequence=1)

    for _ in range(2):
        assert await gate.run_once(
            endpoint="new", model=Receipt, action=action
        ) == Receipt(sequence=1)
    assert events == ["once"]


async def test_write_gate_rejects_blank_idempotency_key() -> None:
    gate = WriteGate(
        IdempotencyStore(cache=InMemoryCache(), namespace="unit"),
        "   ",
        CallerContext(uuid.UUID(int=1), "user", "role"),
    )
    calls: list[int] = []

    async def action() -> Receipt:
        calls.append(1)
        return Receipt(sequence=1)

    with pytest.raises(ValidationFailed):
        await gate.run_once(endpoint="new", model=Receipt, action=action)
    assert calls == []
