"""验证主题登记并发幂等、批量查询与注销广播契约。"""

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

TOPIC = "opcua:1"  # 测试主题名
CODE = "opcua:view"  # 测试权限码
OTHER_CODE = "opcua:manage"  # 对照测试权限码


class _Catalog:
    """提供固定权限码集合的假目录。"""

    async def known_codes(self) -> frozenset[str]:
        """返回预设的已知权限码集合。"""
        return frozenset({CODE, OTHER_CODE})


class _RacedDatabase:
    """模拟提交阶段触发唯一约束冲突的假数据库。"""

    def __init__(self) -> None:
        """初始化假数据库的挂起插入状态。"""
        self.has_pending_insert = False

    def session(self) -> Self:
        """返回可作为异步上下文使用的假会话。"""
        return self

    async def __aenter__(self) -> Self:
        """进入异步会话上下文并返回自身。"""
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        _exc: BaseException | None,
        _traceback: TracebackType | None,
    ) -> None:
        """退出上下文并在冲突时抛出唯一约束异常。

        Args: exc_type, _exc, _traceback。
        """
        if exc_type is None and self.has_pending_insert:
            raise IntegrityError("INSERT", {}, Exception("duplicate key"))


class _RacedTopics:
    """模拟竞争写入后才可见胜出记录的假主题仓储。"""

    def __init__(self, database: _RacedDatabase, *, winner_code: str) -> None:
        """初始化竞争场景的主题仓储。Args: database, winner_code。"""
        self._database = database
        self._winner = TopicDeclaration(
            topic=TOPIC, required_code=winner_code, publisher="other-replica"
        )
        self._is_winner_visible = False

    async def get_by_topic(
        self,
        _session: object,
        _topic: str,
        *,
        should_lock_key_share: bool = False,
    ) -> TopicDeclaration | None:
        """按主题返回可见的声明记录。

        Args: _session, _topic, should_lock_key_share。
        """
        del should_lock_key_share
        return self._winner if self._is_winner_visible else None

    def add(self, _session: object, _row: TopicDeclaration) -> None:
        """标记存在待提交的主题插入。Args: _session, _row。"""
        self._database.has_pending_insert = True

    async def insert_if_absent(
        self, _session: object, **_fields: object
    ) -> bool:
        """模拟并发插入失败并让胜出记录可见。Args: _session, _fields。"""
        self._is_winner_visible = True
        return False


def _registry(*, winner_code: str) -> TopicRegistry:
    """构造带竞争假仓储的主题登记服务。Args: winner_code。"""
    database = _RacedDatabase()
    return TopicRegistry(
        database=cast("Database", database),
        catalog=cast("Any", _Catalog()),
        topics=cast(
            "TopicCrud", _RacedTopics(database, winner_code=winner_code)
        ),
    )


async def _declare(registry: TopicRegistry, *, code: str) -> None:
    """以指定权限码向主题登记服务声明测试主题。Args: registry, code。"""
    await registry.declare(topic=TOPIC, required_code=code, publisher="opcua")


async def test_losing_a_declare_race_with_the_same_code_succeeds() -> None:
    """验证并发登记失败但权限码一致时幂等成功。"""
    assert await _declare(_registry(winner_code=CODE), code=CODE) is None


async def test_losing_a_declare_race_with_another_code_conflicts() -> None:
    """验证并发登记失败且权限码不同时抛出冲突异常。"""
    with pytest.raises(TopicAlreadyDeclared):
        await _declare(_registry(winner_code=OTHER_CODE), code=CODE)


class _RecordingSession:
    """记录已执行 SQL 语句并返回预设标量的假会话。"""

    def __init__(self, *, inserted: object) -> None:
        """初始化记录会话与预设返回值。Args: inserted。"""
        self.statements: list[Any] = []
        self._inserted = inserted
        self.rowcount = 1 if inserted is not None else 0

    async def execute(self, statement: object) -> "_RecordingSession":
        """记录执行语句并返回自身。Args: statement。"""
        self.statements.append(statement)
        return self

    def scalar_one_or_none(self) -> object:
        """返回预设的标量查询结果。"""
        return self._inserted


async def _insert(session: _RecordingSession) -> bool:
    """调用仓储插入测试主题。Args: session。"""
    return await TopicCrud().insert_if_absent(
        cast("Any", session),
        topic=TOPIC,
        required_code=CODE,
        publisher="opcua",
    )


async def test_the_insert_yields_to_the_unique_constraint() -> None:
    """验证主题插入在冲突时忽略并返回未插入。"""
    session = _RecordingSession(inserted=None)
    assert await _insert(session) is False
    compiled = str(session.statements[0].compile(dialect=postgresql.dialect()))
    assert "ON CONFLICT (topic) DO NOTHING" in compiled


async def test_a_returned_row_means_the_insert_happened() -> None:
    """验证插入返回行标识时判定为新增成功。"""
    assert await _insert(_RecordingSession(inserted="row-id")) is True


class _CountingTopics:
    """记录批量查询调用次数的假主题仓储。"""

    def __init__(self, declared: dict[str, str]) -> None:
        """初始化主题权限映射与计数。Args: declared。"""
        self._declared = declared
        self.calls = 0

    async def required_codes_of(
        self, _session: object, topics: frozenset[str]
    ) -> dict[str, str]:
        """返回给定主题集合所需的权限码映射。Args: _session, topics。"""
        self.calls += 1
        return {
            topic: code
            for topic, code in self._declared.items()
            if topic in topics
        }


async def test_denied_topics_asks_the_table_once_for_all_topics() -> None:
    """验证批量校验被拒主题仅查询一次主题仓储。"""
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
    """验证批量读取主题所需权限码只发出单次 IN 查询。"""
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
    """验证查询空主题集合时不发起数据库请求。"""
    session = _RecordingSession(inserted=None)

    codes = await TopicCrud().required_codes_of(
        cast("Any", session), frozenset()
    )

    assert (codes, session.statements) == ({}, [])


async def test_delete_by_topic_uses_atomic_delete() -> None:
    """验证按主题删除返回真实删除结果且仅执行单条原子删除语句。"""
    hit = _RecordingSession(inserted="deleted-id")
    assert await TopicCrud().delete_by_topic(cast("Any", hit), TOPIC) is True
    compiled = str(hit.statements[0].compile(dialect=postgresql.dialect()))
    assert len(hit.statements) == 1
    assert "DELETE FROM" in compiled

    miss = _RecordingSession(inserted=None)
    assert await TopicCrud().delete_by_topic(cast("Any", miss), TOPIC) is False


class _DeleteTopics:
    """返回固定删除结果的假主题仓储。"""

    def __init__(self, *, is_removed: bool) -> None:
        """初始化删除结果。Args: is_removed。"""
        self._is_removed = is_removed

    async def delete_by_topic(self, _session: object, _topic: str) -> bool:
        """返回预设的主题删除结果。Args: _session, _topic。"""
        return self._is_removed


class _RecordingPubSub:
    """记录发布频道与控制消息的假发布订阅组件。"""

    def __init__(self) -> None:
        """初始化已发布消息列表。"""
        self.published: list[tuple[str, dict[str, Any]]] = []

    async def publish(self, channel: str, envelope: dict[str, Any]) -> int:
        """记录待发布消息并返回模拟订阅数。Args: channel, envelope。"""
        self.published.append((channel, envelope))
        return 1


async def test_revoke_unbinds_local_subscribers_and_broadcasts_control() -> (
    None
):
    """验证注销主题会解绑本地订阅并广播退订控制消息。"""
    connections = ConnectionRegistry()
    sent: list[dict[str, object]] = []

    async def send(msg: dict[str, object]) -> None:
        """记录发出的 JSON 控制消息。Args: msg。"""
        sent.append(msg)

    async def send_frame(_frame: str) -> None:
        """丢弃待发送的文本帧。Args: _frame。"""
        return None  # noqa: RET501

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
    """模拟冲突后记录被并发注销的主题仓储。"""

    def __init__(self, *, succeed_on_attempt: int | None) -> None:
        """初始化允许插入成功的尝试次数。Args: succeed_on_attempt。"""
        self._succeed_on_attempt = succeed_on_attempt
        self.insert_attempts = 0
        self.lookup_attempts = 0

    async def insert_if_absent(
        self, _session: object, **_fields: object
    ) -> bool:
        """按尝试次数模拟插入是否成功。Args: _session, _fields。"""
        self.insert_attempts += 1
        return self.insert_attempts == self._succeed_on_attempt

    async def get_by_topic(
        self,
        _session: object,
        _topic: str,
        *,
        should_lock_key_share: bool = False,
    ) -> TopicDeclaration | None:
        """模拟查不到冲突主题记录。

        Args: _session, _topic, should_lock_key_share。
        """
        del should_lock_key_share
        self.lookup_attempts += 1
        return None


async def test_declare_retries_insert_when_conflicting_row_is_revoked() -> None:
    """验证并发注销导致冲突后空查时会重试登记直至成功。"""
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
    """验证持续并发注销耗尽重试后抛出冲突异常。"""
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
