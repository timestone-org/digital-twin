"""匿名授权登记的并发注销防护：父行加锁与外键异常映射。"""

from types import TracebackType
from typing import Any, Self, cast

import pytest
from realtime_hub.apps.channel.crud import PublicGrantCrud, TopicCrud
from realtime_hub.apps.channel.errors import TopicNotDeclared
from realtime_hub.apps.channel.models import TopicDeclaration
from realtime_hub.apps.channel.services import PublicGrantRegistry
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError

from lib.db import Database

TOPIC = "dashboard:d1"
TICKET_HASH = "a" * 64


class _StubDatabase:
    def session(self) -> Self:
        return self

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        _exc_type: type[BaseException] | None,
        _exc: BaseException | None,
        _traceback: TracebackType | None,
    ) -> None:
        return None


class _RecordingTopics:
    def __init__(self, declaration: TopicDeclaration | None) -> None:
        self._declaration = declaration
        self.calls: list[tuple[str, bool]] = []

    async def get_by_topic(
        self,
        _session: object,
        topic: str,
        *,
        should_lock_key_share: bool = False,
    ) -> TopicDeclaration | None:
        self.calls.append((topic, should_lock_key_share))
        return self._declaration


class _RaisingGrants:
    def __init__(self, error: Exception | None = None) -> None:
        self._error = error
        self.calls = 0

    async def upsert(
        self,
        _session: object,
        *,
        ticket_hash: str,
        topic: str,
        publisher: str,
    ) -> None:
        del ticket_hash, topic, publisher
        self.calls += 1
        if self._error is not None:
            raise self._error


class _RecordingSession:
    def __init__(self) -> None:
        self.statements: list[Any] = []

    async def execute(self, statement: object) -> "_RecordingSession":
        self.statements.append(statement)
        return self

    def scalars(self) -> "_RecordingSession":
        return self

    def one_or_none(self) -> None:
        return None


class _PgDriverError(Exception):
    def __init__(
        self,
        message: str,
        *,
        constraint_name: str | None = None,
        sqlstate: str | None = None,
    ) -> None:
        super().__init__(message)
        self.constraint_name = constraint_name
        self.sqlstate = sqlstate


def _fk_integrity_error(
    *,
    constraint_name: str | None = None,
    sqlstate: str | None = None,
    message: str = "foreign key violation",
    is_wrapped: bool = True,
) -> IntegrityError:
    driver_error = _PgDriverError(
        message, constraint_name=constraint_name, sqlstate=sqlstate
    )
    if is_wrapped:
        orig = Exception(message)
        orig.__cause__ = driver_error
        return IntegrityError("INSERT", {}, orig)
    return IntegrityError("INSERT", {}, driver_error)


async def test_topic_crud_get_by_topic_supports_for_key_share() -> None:
    session = _RecordingSession()
    await TopicCrud().get_by_topic(
        cast("Any", session), TOPIC, should_lock_key_share=True
    )
    await TopicCrud().get_by_topic(
        cast("Any", session), TOPIC, should_lock_key_share=False
    )

    locked_sql = str(
        session.statements[0].compile(dialect=postgresql.dialect())
    )
    plain_sql = str(session.statements[1].compile(dialect=postgresql.dialect()))
    assert "FOR KEY SHARE" in locked_sql
    assert "FOR KEY SHARE" not in plain_sql


async def test_declare_grant_locks_parent_topic_with_for_key_share() -> None:
    declaration = TopicDeclaration(
        topic=TOPIC, required_code="dashboard:view", publisher="platform"
    )
    topics = _RecordingTopics(declaration)
    grants = _RaisingGrants()
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", grants),
        topics=cast("TopicCrud", topics),
    )

    await registry.declare(
        ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
    )

    assert topics.calls == [(TOPIC, True)]
    assert grants.calls == 1


@pytest.mark.parametrize(
    "error",
    [
        _fk_integrity_error(constraint_name="fk_public_grant_topic"),
        _fk_integrity_error(sqlstate="23503", is_wrapped=False),
        _fk_integrity_error(
            message='violates foreign key constraint "fk_public_grant_topic"',
            is_wrapped=False,
        ),
    ],
)
async def test_declare_grant_maps_topic_fk_violation_to_topic_not_declared(
    error: IntegrityError,
) -> None:
    declaration = TopicDeclaration(
        topic=TOPIC, required_code="dashboard:view", publisher="platform"
    )
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", _RaisingGrants(error)),
        topics=cast("TopicCrud", _RecordingTopics(declaration)),
    )

    with pytest.raises(TopicNotDeclared):
        await registry.declare(
            ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
        )


async def test_declare_grant_re_raises_unrelated_integrity_error() -> None:
    declaration = TopicDeclaration(
        topic=TOPIC, required_code="dashboard:view", publisher="platform"
    )
    other = _fk_integrity_error(
        constraint_name="uq_public_grant_ticket_hash",
        sqlstate="23505",
        message="duplicate key",
    )
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", _RaisingGrants(other)),
        topics=cast("TopicCrud", _RecordingTopics(declaration)),
    )

    with pytest.raises(IntegrityError):
        await registry.declare(
            ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
        )
