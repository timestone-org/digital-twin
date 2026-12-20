"""提供主题消息序列号分配与跨副本扇出发布服务。"""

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
    ) -> int:
        """发布主题消息并返回分配的序号。Args: topic, items, traceparent。"""
        if len(items) > self._max_items:
            raise PayloadTooLarge(
                f"单条推送最多 {self._max_items} 个条目，请分片后重试"
            )
        now = utcnow()
        async with self._database.session() as session:
            seq = await self._topics.bump_seq(session, topic, now=now)
        if seq is None:
            raise TopicNotDeclared(f"主题 {topic} 未登记，无法推送")

        envelope = _envelope(
            topic=topic,
            items=items,
            seq=seq,
            now=now,
            traceparent=traceparent,
        )
        delivered = await self._pubsub.publish(self._channel, envelope)
        _logger.info(
            "message_published",
            "消息已扇出",
            topic=topic,
            seq=seq,
            items=len(items),
            replicas=delivered,
        )
        return seq


def _envelope(
    *,
    topic: str,
    items: list[dict[str, Any]],
    seq: int,
    now: datetime,
    traceparent: str | None,
) -> dict[str, Any]:
    """构造发送给客户端的数据消息信封。

    Args: topic, items, seq, now, traceparent。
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
    return envelope
