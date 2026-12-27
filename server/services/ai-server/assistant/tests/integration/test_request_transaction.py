"""真实提交、首个会话回执与同键重放。"""

import uuid

import httpx
import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.models import ChatSession
from ai_assistant.container import Container
from ai_assistant.deps import get_session
from ai_assistant.settings import API_PREFIX
from integration.conftest import DbStack, HeaderFactory
from lib.testing import deferred_commit_failure

pytestmark = pytest.mark.requires_postgres


@pytest.mark.parametrize(
    "has_key", [False, True], ids=["ordinary", "idempotent"]
)
async def test_new_session_is_acknowledged_only_after_commit(
    db_stack: DbStack,
    sign: HeaderFactory,
    monkeypatch: pytest.MonkeyPatch,
    has_key: bool,
) -> None:
    """验证新建会话仅在事务提交成功后返回成功响应。

    Args: db_stack, sign, monkeypatch, has_key。
    """
    app = db_stack.app
    container: Container = app.state.container
    monkeypatch.delitem(app.dependency_overrides, get_session, raising=False)
    original = container.database.session
    title = "commit-" + uuid.uuid4().hex
    headers = sign(["assistant:use"])
    if has_key:
        headers["Idempotency-Key"] = str(uuid.uuid4())
    payload = {"title": title, "surface_kind": "report-editor"}
    url = f"{API_PREFIX}/sessions"
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://test", timeout=10
    ) as client:
        with monkeypatch.context() as patch:
            patch.setattr(
                container.database, "session", deferred_commit_failure(original)
            )
            rejected = await client.post(url, json=payload, headers=headers)
        statement = select(ChatSession).where(ChatSession.title == title)
        async with original() as db:
            assert await db.scalar(statement) is None
        assert rejected.status_code == httpx.codes.INTERNAL_SERVER_ERROR
        assert rejected.json()["trace_id"]
        created = await client.post(url, json=payload, headers=headers)
        assert created.status_code == httpx.codes.CREATED
        async with original() as db:
            row = await db.scalar(statement)
            assert row is not None
            assert str(row.id) == created.json()["data"]["id"]
            await db.delete(row)


async def test_lost_commit_reply_does_not_create_a_second_session(
    db_stack: DbStack, sign: HeaderFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证提交回执丢失后同键重试不会创建重复会话。

    Args: db_stack, sign, monkeypatch。
    """
    app = db_stack.app
    container: Container = app.state.container
    monkeypatch.delitem(app.dependency_overrides, get_session, raising=False)
    title = "ack-" + uuid.uuid4().hex
    original = AsyncSession.commit

    async def lost_ack(session: AsyncSession) -> None:
        """提交后模拟回执丢失超时。

        Args: session。
        """
        writes_session = (
            session.in_transaction()
            and await session.scalar(
                select(ChatSession.id).where(ChatSession.title == title)
            )
            is not None
        )
        await original(session)
        if writes_session:
            raise TimeoutError("本地测试丢弃已提交事务的回执")

    headers = {**sign(["assistant:use"]), "Idempotency-Key": str(uuid.uuid4())}
    payload = {"title": title, "surface_kind": "report-editor"}
    url = f"{API_PREFIX}/sessions"
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://test", timeout=10
    ) as client:
        with monkeypatch.context() as patch:
            patch.setattr(AsyncSession, "commit", lost_ack)
            first = await client.post(url, json=payload, headers=headers)
        second = await client.post(url, json=payload, headers=headers)
    async with container.database.session() as db:
        made = list(
            (
                await db.scalars(
                    select(ChatSession.id).where(ChatSession.title == title)
                )
            ).all()
        )
        await db.execute(delete(ChatSession).where(ChatSession.title == title))
    assert (first.status_code, second.status_code, len(made)) == (
        httpx.codes.SERVICE_UNAVAILABLE,
        httpx.codes.CONFLICT,
        1,
    )
