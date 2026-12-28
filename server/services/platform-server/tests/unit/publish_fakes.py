"""发布面跨进程依赖的进程内假件，涵盖快照、订阅表、实时服务与租约。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from platform_server.apps.collect.services import PointReading
from platform_server.apps.dashboard.services.viewers import (
    ID_COLUMN,
    TOPIC_COLUMN,
)
from platform_server.realtime import PublishFrame


@dataclass
class FakeSnapshotSource:
    """按请求名单返回预置读数的快照源替身。"""

    readings: dict[str, PointReading] = field(
        default_factory=dict[str, PointReading]
    )
    failure: Exception | None = None
    asked: list[tuple[str, ...]] = field(default_factory=list[tuple[str, ...]])
    is_closed: bool = False

    async def read(self, node_keys: Sequence[str]) -> dict[str, PointReading]:
        """按点位键读取预置快照值。Args: node_keys。"""
        self.asked.append(tuple(node_keys))
        if self.failure is not None:
            raise self.failure
        return {
            node_key: self.readings[node_key]
            for node_key in node_keys
            if node_key in self.readings
        }

    async def ping(self) -> bool:
        """返回快照源是否可用。"""
        return self.failure is None

    async def close(self) -> None:
        """标记快照源已关闭。"""
        self.is_closed = True


@dataclass
class FakeViewerSource:
    """订阅表的只读面。用例直接给行，不解析 SQL。"""

    rows: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )
    failure: Exception | None = None
    queries: list[tuple[str, dict[str, object]]] = field(
        default_factory=list[tuple[str, dict[str, object]]]
    )

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """记录查询并返回预置订阅行。Args: sql, params。"""
        self.queries.append((sql, dict(params)))
        if self.failure is not None:
            raise self.failure
        return list(self.rows)


def subscription_row(
    topic: str, subscription_id: uuid.UUID
) -> dict[str, object]:
    """造一条订阅行，键名与只读查询选出的列一致。

    Args: topic, subscription_id（订阅行主键，退订重订会换新）。
    """
    return {TOPIC_COLUMN: topic, ID_COLUMN: subscription_id}


@dataclass
class FakeRealtime:
    """hub 的内部端点。记下每一次调用，并能整体判失败。"""

    known_topics: list[str] = field(default_factory=list[str])
    declared: list[tuple[str, str, str]] = field(
        default_factory=list[tuple[str, str, str]]
    )
    revoked: list[str] = field(default_factory=list[str])
    known_grants: list[str] = field(default_factory=list[str])
    granted: list[tuple[str, str, str]] = field(
        default_factory=list[tuple[str, str, str]]
    )
    revoked_grants: list[str] = field(default_factory=list[str])
    published: list[tuple[str, list[dict[str, Any]], str | None]] = field(
        default_factory=list[tuple[str, list[dict[str, Any]], str | None]]
    )
    direct: list[
        tuple[str, list[dict[str, Any]], tuple[uuid.UUID, ...], str | None]
    ] = field(
        default_factory=list[
            tuple[str, list[dict[str, Any]], tuple[uuid.UUID, ...], str | None]
        ]
    )
    batches: list[list[PublishFrame]] = field(
        default_factory=list[list[PublishFrame]]
    )
    is_reachable: bool = True
    # 只有写挂、读还通：登记失败的计数口径要靠它走到逐条登记那一步
    is_listable_when_down: bool = False

    async def declare(
        self, *, topic: str, required_code: str, publisher: str
    ) -> bool:
        """登记实时主题。Args: topic, required_code, publisher。"""
        self.declared.append((topic, required_code, publisher))
        if self.is_reachable:
            self.known_topics.append(topic)
        return self.is_reachable

    async def topics(self, publisher: str) -> list[str] | None:
        """列出指定发布者的已知主题。Args: publisher。"""
        del publisher
        if self.is_reachable or self.is_listable_when_down:
            return list(self.known_topics)
        return None

    async def revoke(self, topic: str) -> bool:
        """撤销指定实时主题。Args: topic。"""
        self.revoked.append(topic)
        if self.is_reachable and topic in self.known_topics:
            self.known_topics.remove(topic)
        return self.is_reachable

    async def declare_grant(
        self, *, ticket_hash: str, topic: str, publisher: str
    ) -> bool:
        """登记主题授权票据。Args: ticket_hash, topic, publisher。"""
        self.granted.append((ticket_hash, topic, publisher))
        if self.is_reachable:
            self.known_grants.append(ticket_hash)
        return self.is_reachable

    async def grants(self, publisher: str) -> list[str] | None:
        """列出指定发布者的已知授权票据。Args: publisher。"""
        del publisher
        if self.is_reachable or self.is_listable_when_down:
            return list(self.known_grants)
        return None

    async def revoke_grant(self, ticket_hash: str) -> bool:
        """撤销指定授权票据。Args: ticket_hash。"""
        self.revoked_grants.append(ticket_hash)
        if self.is_reachable and ticket_hash in self.known_grants:
            self.known_grants.remove(ticket_hash)
        return self.is_reachable

    async def publish(
        self,
        *,
        topic: str,
        items: list[dict[str, Any]],
        traceparent: str | None = None,
        target_connections: Sequence[uuid.UUID] | None = None,
    ) -> bool:
        """记录向指定主题发布的消息，区分广播与定向投递。

        Args: topic, items, traceparent, target_connections。
        """
        if target_connections:
            self.direct.append(
                (topic, list(items), tuple(target_connections), traceparent)
            )
        else:
            self.published.append((topic, list(items), traceparent))
        return self.is_reachable

    async def publish_batch(
        self,
        frames: Sequence[PublishFrame],
        *,
        traceparent: str | None = None,
    ) -> bool:
        """记录批量发布的实时帧并按投递方式归类。

        Args: frames, traceparent。
        """
        self.batches.append(list(frames))
        for frame in frames:
            if frame.target_connections:
                self.direct.append(
                    (
                        frame.topic,
                        list(frame.items),
                        frame.target_connections,
                        traceparent,
                    )
                )
            else:
                self.published.append(
                    (frame.topic, list(frame.items), traceparent)
                )
        return self.is_reachable


@dataclass
class FakeLease:
    """租约接口的进程内假件。"""

    is_grantable: bool = True
    is_renewable: bool = True
    ledger: list[str] = field(default_factory=list[str])
    is_closed: bool = False

    async def acquire(self) -> bool:
        """尝试获取租约并记录调用。"""
        self.ledger.append("acquire")
        return self.is_grantable

    async def renew(self) -> bool:
        """尝试续期租约并记录调用。"""
        self.ledger.append("renew")
        return self.is_renewable

    async def release(self) -> None:
        """释放租约并记录调用。"""
        self.ledger.append("release")

    async def close(self) -> None:
        """标记租约已关闭。"""
        self.is_closed = True
