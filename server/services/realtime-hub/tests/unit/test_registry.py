"""主题登记的并发口径：同码重复登记幂等，且不靠「先查再插」。

⚠ 两个推送方并发登记时唯一约束只在提交那一刻炸，真库上才复现得稳；这里用
假件把「查的时候还没有、写的时候已经有了」钉成确定的时序。
"""

import uuid
from datetime import timedelta
from types import TracebackType
from typing import Any, Self, cast

import pytest
from realtime_hub.apps.channel.crud import TopicCrud
from realtime_hub.apps.channel.errors import TopicAlreadyDeclared
from realtime_hub.apps.channel.models import TopicDeclaration
from realtime_hub.apps.channel.services import (
    Connection,
    ConnectionRegistry,
    TopicRegistry,
)
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError

from lib.db import Database
from lib.errors import Conflict
from lib.utils.timeutils import utcnow

TOPIC = "opcua:1"
CODE = "opcua:view"
OTHER_CODE = "opcua:manage"


class _Catalog:
    async def known_codes(self) -> frozenset[str]:
        return frozenset({CODE, OTHER_CODE})


class _RacedDatabase:
    """别的副本抢先提交了同名主题：提交撞唯一约束。"""

    def __init__(self) -> None:
        self.has_pending_insert = False

    def session(self) -> Self:
        return self

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        _exc: BaseException | None,
        _traceback: TracebackType | None,
    ) -> None:
        if exc_type is None and self.has_pending_insert:
            raise IntegrityError("INSERT", {}, Exception("duplicate key"))


class _RacedTopics:
    """胜出方的行只在抢写之后才看得见的主题表。"""

    def __init__(self, database: _RacedDatabase, *, winner_code: str) -> None:
        self._database = database
        self._winner = TopicDeclaration(
            topic=TOPIC, required_code=winner_code, publisher="other-replica"
        )
        self._is_winner_visible = False

    async def get_by_topic(
        self, _session: object, _topic: str
    ) -> TopicDeclaration | None:
        return self._winner if self._is_winner_visible else None

    def add(self, _session: object, _row: TopicDeclaration) -> None:
        self._database.has_pending_insert = True

    async def insert_if_absent(
        self, _session: object, **_fields: object
    ) -> bool:
        self._is_winner_visible = True
        return False


def _registry(*, winner_code: str) -> TopicRegistry:
    database = _RacedDatabase()
    return TopicRegistry(
        database=cast("Database", database),
        catalog=cast("Any", _Catalog()),
        topics=cast(
            "TopicCrud", _RacedTopics(database, winner_code=winner_code)
        ),
    )


async def _declare(registry: TopicRegistry, *, code: str) -> None:
    await registry.declare(topic=TOPIC, required_code=code, publisher="opcua")


async def test_losing_a_declare_race_with_the_same_code_succeeds() -> None:
    assert await _declare(_registry(winner_code=CODE), code=CODE) is None


async def test_losing_a_declare_race_with_another_code_conflicts() -> None:
    with pytest.raises(TopicAlreadyDeclared):
        await _declare(_registry(winner_code=OTHER_CODE), code=CODE)


class _RecordingSession:
    def __init__(self, *, inserted: object) -> None:
        self.statements: list[Any] = []
        self._inserted = inserted

    async def execute(self, statement: object) -> "_RecordingSession":
        self.statements.append(statement)
        return self

    def scalar_one_or_none(self) -> object:
        return self._inserted


async def _insert(session: _RecordingSession) -> bool:
    return await TopicCrud().insert_if_absent(
        cast("Any", session),
        topic=TOPIC,
        required_code=CODE,
        publisher="opcua",
    )


async def test_the_insert_yields_to_the_unique_constraint() -> None:
    session = _RecordingSession(inserted=None)
    assert await _insert(session) is False
    compiled = str(session.statements[0].compile(dialect=postgresql.dialect()))
    assert "ON CONFLICT (topic) DO NOTHING" in compiled


async def test_a_returned_row_means_the_insert_happened() -> None:
    assert await _insert(_RecordingSession(inserted="row-id")) is True


class _CountingTopics:
    """按主题回声明码的假表，记下被问了几次。"""

    def __init__(self, declared: dict[str, str]) -> None:
        self._declared = declared
        self.calls = 0

    async def required_codes_of(
        self, _session: object, topics: frozenset[str]
    ) -> dict[str, str]:
        self.calls += 1
        return {
            topic: code
            for topic, code in self._declared.items()
            if topic in topics
        }


async def test_denied_topics_asks_the_table_once_for_all_topics() -> None:
    # ⚠ 换票时按主题逐个开事务，一面墙同时换票就是 K×连接数次单行查询
    topics = _CountingTopics({"a:1": CODE, "a:2": OTHER_CODE})
    registry = TopicRegistry(
        database=cast("Database", _RacedDatabase()),
        catalog=cast("Any", _Catalog()),
        topics=cast("TopicCrud", topics),
    )

    denied = await registry.denied_topics(
        topics=frozenset({"a:1", "a:2", "gone:3"}), codes=frozenset({CODE})
    )

    assert (denied, topics.calls) == (frozenset({"a:2", "gone:3"}), 1)


async def test_required_codes_of_is_one_in_query() -> None:
    session = _RecordingSession(inserted=None)
    session.tuples = lambda: session  # type: ignore[attr-defined]  # 测试注入
    session.all = lambda: [("a:1", CODE)]  # type: ignore[attr-defined]  # 同上

    codes = await TopicCrud().required_codes_of(
        cast("Any", session), frozenset({"a:1", "a:2"})
    )

    compiled = str(session.statements[0].compile(dialect=postgresql.dialect()))
    assert (codes, len(session.statements), " IN " in compiled) == (
        {"a:1": CODE},
        1,
        True,
    )


async def test_no_topics_means_no_query() -> None:
    session = _RecordingSession(inserted=None)

    codes = await TopicCrud().required_codes_of(
        cast("Any", session), frozenset()
    )

    assert (codes, session.statements) == ({}, [])


async def test_delete_by_topic_uses_atomic_delete_returning() -> None:
    """注销主题必须使用单条 DELETE ... RETURNING，避免并发误报 True。"""
    hit = _RecordingSession(inserted="deleted-id")
    assert await TopicCrud().delete_by_topic(cast("Any", hit), TOPIC) is True
    compiled = str(hit.statements[0].compile(dialect=postgresql.dialect()))
    assert len(hit.statements) == 1
    assert "DELETE FROM" in compiled
    assert "RETURNING" in compiled

    miss = _RecordingSession(inserted=None)
    assert await TopicCrud().delete_by_topic(cast("Any", miss), TOPIC) is False


class _DeleteTopics:
    def __init__(self, *, is_removed: bool) -> None:
        self._is_removed = is_removed

    async def delete_by_topic(self, _session: object, _topic: str) -> bool:
        return self._is_removed


class _RecordingPubSub:
    def __init__(self) -> None:
        self.published: list[tuple[str, dict[str, Any]]] = []

    async def publish(self, channel: str, envelope: dict[str, Any]) -> int:
        self.published.append((channel, envelope))
        return 1


async def test_revoke_unbinds_local_subscribers_and_broadcasts_control() -> (
    None
):
    """注销主题后必须立即解绑本地连接并向全集群扇出退订控制消息。"""
    connections = ConnectionRegistry()
    sent: list[dict[str, object]] = []

    async def send(msg: dict[str, object]) -> None:
        sent.append(msg)

    async def send_frame(_frame: str) -> None:
        return None

    conn = Connection(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        codes=frozenset({CODE}),
        expires_at=utcnow() + timedelta(minutes=15),
        send=send,
        send_frame=send_frame,
    )
    await connections.add(conn)
    await connections.bind(conn.id, TOPIC)

    pubsub = _RecordingPubSub()
    registry = TopicRegistry(
        database=cast("Database", _RacedDatabase()),
        catalog=cast("Any", _Catalog()),
        topics=cast("TopicCrud", _DeleteTopics(is_removed=True)),
        connections=connections,
        pubsub=cast("Any", pubsub),
        fanout_channel="realtime.fanout",
    )

    removed = await registry.revoke(topic=TOPIC)

    assert removed is True
    assert await connections.subscribers(TOPIC) == ()
    assert sent == [
        {
            "type": "system",
            "event": "unsubscribed",
            "topic": TOPIC,
            "reason": "topic_revoked",
        }
    ]
    assert len(pubsub.published) == 1
    channel, envelope = pubsub.published[0]
    assert channel == "realtime.fanout"
    assert envelope["type"] == "system"
    assert envelope["event"] == "topic_revoked"
    assert envelope["topic"] == TOPIC
    assert isinstance(envelope["traceparent"], str)
    assert envelope["traceparent"]


class _RevokeRacingTopics:
    """模拟冲突后被并发注销删行的主题表。"""

    def __init__(self, *, succeed_on_attempt: int | None) -> None:
        self._succeed_on_attempt = succeed_on_attempt
        self.insert_attempts = 0
        self.lookup_attempts = 0

    async def insert_if_absent(
        self, _session: object, **_fields: object
    ) -> bool:
        self.insert_attempts += 1
        return self.insert_attempts == self._succeed_on_attempt

    async def get_by_topic(
        self, _session: object, _topic: str
    ) -> TopicDeclaration | None:
        self.lookup_attempts += 1
        return None


async def test_declare_retries_insert_when_conflicting_row_is_revoked() -> None:
    """并发注销导致冲突后空查时必须重试插入，直到实际落库。"""
    topics = _RevokeRacingTopics(succeed_on_attempt=2)
    registry = TopicRegistry(
        database=cast("Database", _RacedDatabase()),
        catalog=cast("Any", _Catalog()),
        topics=cast("TopicCrud", topics),
    )

    await registry.declare(topic=TOPIC, required_code=CODE, publisher="opcua")

    assert topics.insert_attempts == 2
    assert topics.lookup_attempts == 1


async def test_declare_raises_conflict_after_exhausting_revoke_retries() -> (
    None
):
    """持续并发注销耗尽重试次数时返回 409 Conflict，绝不静默返回成功。"""
    topics = _RevokeRacingTopics(succeed_on_attempt=None)
    registry = TopicRegistry(
        database=cast("Database", _RacedDatabase()),
        catalog=cast("Any", _Catalog()),
        topics=cast("TopicCrud", topics),
    )

    with pytest.raises(Conflict):
        await registry.declare(
            topic=TOPIC, required_code=CODE, publisher="opcua"
        )

    assert topics.insert_attempts == 3
    assert topics.lookup_attempts == 3
