"""提供主题消息序列号分配与跨副本扇出发布服务。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from lib.cache import PubSub
from lib.cache.pubsub import TRACEPARENT_KEY
from lib.db import Database
from lib.logging import get_logger
from lib.logging.context import current_log_context
from lib.utils.timeutils import utcnow
from realtime_hub.apps.channel.crud import TopicCrud
from realtime_hub.apps.channel.errors import PayloadTooLarge, TopicNotDeclared

_logger = get_logger("realtime.publisher")

MESSAGE_TYPE_DATA = "data"  # 数据消息信封类型
DELIVERY_DIRECT = "direct"  # 定向单播投递标识
TARGETS_KEY = "_targets"  # 内部扇出定向连接键名


@dataclass(frozen=True)
class PublishEntry:
    """表示批量发布中的单条主题推送请求。"""

    topic: str
    items: list[dict[str, Any]]
    target_connections: tuple[uuid.UUID, ...] | None = None


class PublishService:
    """向已登记主题分配序号并扇出消息的服务。"""

    def __init__(
        self,
        *,
        database: Database,
        pubsub: PubSub,
        topics: TopicCrud,
        channel: str,
        max_items: int,
    ) -> None:
        """初始化发布服务配置与依赖。

        Args: database, pubsub, topics, channel, max_items。
        """
        self._database = database
        self._pubsub = pubsub
        self._topics = topics
        self._channel = channel
        self._max_items = max_items

    async def publish(
        self,
        *,
        topic: str,
        items: list[dict[str, Any]],
        traceparent: str | None = None,
        target_connections: Sequence[uuid.UUID] | None = None,
    ) -> int:
        """发布主题消息并返回分配或当前序号。

        Args: topic, items, traceparent, target_connections。
        """
        targets = tuple(target_connections) if target_connections else None
        results = await self.publish_batch(
            (
                PublishEntry(
                    topic=topic, items=items, target_connections=targets
                ),
            ),
            traceparent=traceparent,
        )
        return results[0][1]

    async def publish_batch(
        self,
        entries: Sequence[PublishEntry],
        *,
        traceparent: str | None = None,
    ) -> list[tuple[str, int]]:
        """在单次事务内批量分配序号并扇出多条主题消息。

        Args: entries, traceparent。
        """
        for entry in entries:
            if len(entry.items) > self._max_items:
                raise PayloadTooLarge(
                    f"单条推送最多 {self._max_items} 个条目，请分片后重试"
                )
        now = utcnow()
        indexed_entries = list(enumerate(entries))
        ordered_entries = sorted(
            indexed_entries, key=lambda pair: pair[1].topic
        )
        assigned: dict[int, int] = {}
        async with self._database.session() as session:
            for index, entry in ordered_entries:
                seq = (
                    await self._topics.current_seq(session, entry.topic)
                    if entry.target_connections
                    else await self._topics.bump_seq(
                        session, entry.topic, now=now
                    )
                )
                if seq is None:
                    raise TopicNotDeclared(
                        f"主题 {entry.topic} 未登记，无法推送"
                    )
                assigned[index] = seq
        seqs: list[tuple[PublishEntry, int]] = [
            (entry, assigned[index]) for index, entry in indexed_entries
        ]

        published: list[tuple[str, int]] = []
        for entry, seq in seqs:
            envelope = _envelope(
                topic=entry.topic,
                items=entry.items,
                seq=seq,
                now=now,
                traceparent=traceparent,
                target_connections=entry.target_connections,
            )
            delivered = await self._pubsub.publish(self._channel, envelope)
            _logger.info(
                "message_published",
                "消息已扇出",
                topic=entry.topic,
                seq=seq,
                items=len(entry.items),
                replicas=delivered,
            )
            published.append((entry.topic, seq))
        return published


def _envelope(
    *,
    topic: str,
    items: list[dict[str, Any]],
    seq: int,
    now: datetime,
    traceparent: str | None,
    target_connections: Sequence[uuid.UUID] | None = None,
) -> dict[str, Any]:
    """构造发送给客户端的数据消息信封。

    Args: topic, items, seq, now, traceparent, target_connections。
    """
    envelope: dict[str, Any] = {
        "type": MESSAGE_TYPE_DATA,
        "topic": topic,
        "ts": now.isoformat().replace("+00:00", "Z"),
        "seq": seq,
        "payload": {"items": items},
        "trace_id": current_log_context().trace_id,
    }
    if traceparent is not None:
        envelope[TRACEPARENT_KEY] = traceparent
    if target_connections:
        envelope["delivery"] = DELIVERY_DIRECT
        envelope[TARGETS_KEY] = [str(item) for item in target_connections]
    return envelope
