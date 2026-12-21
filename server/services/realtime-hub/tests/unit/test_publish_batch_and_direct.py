"""验证实时枢纽批量推送与单连接定向投递的序号与过滤契约。"""

import json
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import pytest
from realtime_hub.apps.channel.api import internal
from realtime_hub.apps.channel.crud.topic import TopicCrud
from realtime_hub.apps.channel.errors import PayloadTooLarge, TopicNotDeclared
from realtime_hub.apps.channel.schemas import BatchPublishIn, PublishIn
from realtime_hub.apps.channel.services.connections import (
    Connection,
    ConnectionRegistry,
)
from realtime_hub.apps.channel.services.fanout import FanoutListener
from realtime_hub.apps.channel.services.publisher import (
    DELIVERY_DIRECT,
    TARGETS_KEY,
    PublishEntry,
    PublishService,
)

TOPIC = "dashboard:0198f0c0-0000-7000-8000-0000000000a1"  # 测试主题
OTHER = "dashboard:0198f0c0-0000-7000-8000-0000000000a2"  # 第二测试主题


@dataclass
class _FakeDatabase:
    """记录打开事务次数的伪异步数据库。"""

    sessions: int = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[object]:
        """计数并返回占位会话。"""
        self.sessions += 1
        yield object()


@dataclass
class _FakeTopicCrud:
    """提供主题当前序号读取与递增的测试替身。"""

    seqs: dict[str, int] = field(default_factory=dict[str, int])
    bumped: list[str] = field(default_factory=list[str])
    read: list[str] = field(default_factory=list[str])

    async def current_seq(self, _session: object, topic: str) -> int | None:
        """读取主题当前序号而不修改。Args: _session, topic。"""
        self.read.append(topic)
        return self.seqs.get(topic)

    async def bump_seq(
        self, _session: object, topic: str, *, now: datetime
    ) -> int | None:
        """递增并返回主题序号。Args: _session, topic, now。"""
        del now
        self.bumped.append(topic)
        if topic not in self.seqs:
            return None
        self.seqs[topic] += 1
        return self.seqs[topic]


@dataclass
class _FakePubSub:
    """记录发布信封的测试替身。"""

    envelopes: list[tuple[str, dict[str, Any]]] = field(
        default_factory=list[tuple[str, dict[str, Any]]]
    )

    async def publish(self, channel: str, message: dict[str, Any]) -> int:
        """记录扇出消息并返回模拟订阅副本数。Args: channel, message。"""
        self.envelopes.append((channel, message))
        return 1


async def test_direct_publish_reads_seq_without_incrementing() -> None:
    """验证定向推送不递增主题共享序号并携带内部目标清单。"""
    db = _FakeDatabase()
    topics = _FakeTopicCrud(seqs={TOPIC: 7})
    pubsub = _FakePubSub()
    service = PublishService(
        database=db,  # pyright: ignore[reportArgumentType]
        pubsub=pubsub,  # pyright: ignore[reportArgumentType]
        topics=topics,  # pyright: ignore[reportArgumentType]
        channel="fanout",
        max_items=10,
    )
    target = uuid.uuid4()

    seq = await service.publish(
        topic=TOPIC,
        items=[{"nodeKey": "s:1"}],
        target_connections=[target],
    )

    assert seq == 7
    assert topics.read == [TOPIC]
    assert topics.bumped == []
    envelope = pubsub.envelopes[0][1]
    assert envelope["delivery"] == DELIVERY_DIRECT
    assert envelope[TARGETS_KEY] == [str(target)]


async def test_publish_batch_uses_single_session_for_multiple_entries() -> None:
    """验证批量推送在单次数据库会话中处理广播与定向条目。"""
    db = _FakeDatabase()
    topics = _FakeTopicCrud(seqs={TOPIC: 3, OTHER: 10})
    pubsub = _FakePubSub()
    service = PublishService(
        database=db,  # pyright: ignore[reportArgumentType]
        pubsub=pubsub,  # pyright: ignore[reportArgumentType]
        topics=topics,  # pyright: ignore[reportArgumentType]
        channel="fanout",
        max_items=10,
    )
    target = uuid.uuid4()

    results = await service.publish_batch(
        [
            PublishEntry(topic=TOPIC, items=[{"nodeKey": "s:1"}]),
            PublishEntry(
                topic=OTHER,
                items=[{"nodeKey": "s:2"}],
                target_connections=(target,),
            ),
        ]
    )

    assert db.sessions == 1
    assert results == [(TOPIC, 4), (OTHER, 10)]
    assert len(pubsub.envelopes) == 2


async def test_publish_batch_rejects_oversized_or_undeclared_topics() -> None:
    """验证批量推送对超限分片与未登记主题明确拒绝。"""
    db = _FakeDatabase()
    topics = _FakeTopicCrud(seqs={TOPIC: 1})
    pubsub = _FakePubSub()
    service = PublishService(
        database=db,  # pyright: ignore[reportArgumentType]
        pubsub=pubsub,  # pyright: ignore[reportArgumentType]
        topics=topics,  # pyright: ignore[reportArgumentType]
        channel="fanout",
        max_items=1,
    )

    with pytest.raises(PayloadTooLarge):
        await service.publish_batch(
            [PublishEntry(topic=TOPIC, items=[{"a": 1}, {"a": 2}])]
        )
    with pytest.raises(TopicNotDeclared):
        await service.publish_batch(
            [PublishEntry(topic=OTHER, items=[{"a": 1}])]
        )
    assert pubsub.envelopes == []


async def test_fanout_direct_envelope_filters_target_and_strips_key() -> None:
    """验证扇出按定向连接过滤并剥离内部目标字段。"""
    connections = ConnectionRegistry()
    received_a: list[str] = []
    received_b: list[str] = []

    async def send_noop(_message: dict[str, object]) -> None:
        """占位结构化发送回调。Args: _message。"""
        return

    async def send_a(frame: str) -> None:
        """收集连接 A 收到的文本帧。Args: frame。"""
        received_a.append(frame)

    async def send_b(frame: str) -> None:
        """收集连接 B 收到的文本帧。Args: frame。"""
        received_b.append(frame)

    now = datetime.now(UTC)
    conn_a = Connection(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        codes=frozenset(),
        expires_at=now,
        send=send_noop,
        send_frame=send_a,
    )
    conn_b = Connection(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        codes=frozenset(),
        expires_at=now,
        send=send_noop,
        send_frame=send_b,
    )
    await connections.add(conn_a)
    await connections.add(conn_b)
    await connections.bind(conn_a.id, TOPIC)
    await connections.bind(conn_b.id, TOPIC)

    listener = FanoutListener(
        pubsub=_FakePubSub(),  # pyright: ignore[reportArgumentType]
        connections=connections,
        channel="fanout",
    )
    await listener._deliver(
        {
            "type": "data",
            "topic": TOPIC,
            "seq": 5,
            "delivery": DELIVERY_DIRECT,
            "payload": {"items": [{"nodeKey": "s:1"}]},
            TARGETS_KEY: [str(conn_a.id)],
        }
    )
    await listener.stop()

    assert len(received_a) == 1
    assert received_b == []
    decoded = json.loads(received_a[0])
    assert TARGETS_KEY not in decoded
    assert decoded["delivery"] == DELIVERY_DIRECT

    listener_miss = FanoutListener(
        pubsub=_FakePubSub(),  # pyright: ignore[reportArgumentType]
        connections=connections,
        channel="fanout",
    )
    await listener_miss._deliver(
        {
            "type": "data",
            "topic": TOPIC,
            "seq": 6,
            "delivery": DELIVERY_DIRECT,
            "payload": {"items": []},
            TARGETS_KEY: [str(uuid.uuid4())],
        }
    )
    await listener_miss.stop()
    assert len(received_a) == 1


async def test_internal_publish_batch_route_and_topic_current_seq() -> None:
    """验证内部批量发布路由转换参数并返回各主题序号，以及当前序号查询。"""
    topics = _FakeTopicCrud(seqs={TOPIC: 4, OTHER: 8})
    pubsub = _FakePubSub()
    service = PublishService(
        database=_FakeDatabase(),  # pyright: ignore[reportArgumentType]
        topics=topics,  # pyright: ignore[reportArgumentType]
        pubsub=pubsub,  # pyright: ignore[reportArgumentType]
        channel="fanout",
        max_items=50,
    )

    class _StubContainer:
        """暴露发布服务的测试容器。"""

        publisher = service

    conn_id = uuid.uuid4()
    response = await internal.publish_batch(
        BatchPublishIn(
            entries=[
                PublishIn(
                    topic=TOPIC,
                    items=[{"a": 1}],
                    target_connections=[conn_id],
                ),
                PublishIn(topic=OTHER, items=[{"b": 2}]),
            ]
        ),
        _StubContainer(),  # pyright: ignore[reportArgumentType]
        traceparent="00-trace",
    )
    assert response.data is not None
    assert [(item.topic, item.seq) for item in response.data.results] == [
        (TOPIC, 4),
        (OTHER, 9),
    ]

    class _FakeResult:
        """模拟 SQLAlchemy 单值查询结果。"""

        def scalar_one_or_none(self) -> int:
            """返回预设序号。"""
            return 12

    class _FakeSession:
        """模拟仅执行单条查询的异步会话。"""

        async def execute(self, _statement: object) -> _FakeResult:
            """返回模拟查询结果。Args: _statement。"""
            return _FakeResult()

    assert (
        await TopicCrud().current_seq(
            _FakeSession(),  # pyright: ignore[reportArgumentType]
            TOPIC,
        )
        == 12
    )
