"""管理实时主题声明的生命周期与订阅权限校验。"""

import asyncio

from lib.cache import PubSub
from lib.cache.pubsub import TRACEPARENT_KEY
from lib.db import Database
from lib.errors import Conflict
from lib.logging import get_logger
from lib.logging.trace import current_traceparent
from realtime_hub.apps.channel.crud import TopicCrud
from realtime_hub.apps.channel.errors import (
    SubscriptionDenied,
    TopicAlreadyDeclared,
    TopicNotDeclared,
    UnknownPermissionCode,
)
from realtime_hub.apps.channel.services.auth_client import CodeCatalogProtocol
from realtime_hub.apps.channel.services.connections import (
    Connection,
    ConnectionRegistry,
)
from realtime_hub.apps.channel.services.fanout import (
    CONTROL_EVENT_TOPIC_REVOKED,
    CONTROL_TYPE,
    REASON_TOPIC_REVOKED,
    SEND_TIMEOUT_S,
)

_logger = get_logger("realtime.registry")
_DECLARE_MAX_ATTEMPTS = 3  # 主题声明并发冲突重试上限


class TopicRegistry:
    """提供主题登记、注销、查询与订阅鉴权服务。"""

    def __init__(
        self,
        *,
        database: Database,
        catalog: CodeCatalogProtocol,
        topics: TopicCrud,
        connections: ConnectionRegistry | None = None,
        pubsub: PubSub | None = None,
        fanout_channel: str | None = None,
    ) -> None:
        """初始化主题注册服务依赖。

        Args: database, catalog, topics, connections, pubsub, fanout_channel。
        """
        self._database = database
        self._catalog = catalog
        self._topics = topics
        self._connections = connections
        self._pubsub = pubsub
        self._fanout_channel = fanout_channel

    async def declare(
        self, *, topic: str, required_code: str, publisher: str
    ) -> None:
        """幂等登记主题及其所需权限码。

        Args: topic, required_code, publisher。
        """
        known = await self._catalog.known_codes()
        if required_code not in known:
            raise UnknownPermissionCode(
                f"权限码 {required_code} 不在权限码目录里"
            )
        async with self._database.session() as session:
            for _ in range(_DECLARE_MAX_ATTEMPTS):
                is_inserted = await self._topics.insert_if_absent(
                    session,
                    topic=topic,
                    required_code=required_code,
                    publisher=publisher,
                )
                if is_inserted:
                    break
                existing = await self._topics.get_by_topic(
                    session, topic, should_lock_key_share=True
                )
                if existing is None:
                    continue
                if existing.required_code != required_code:
                    raise TopicAlreadyDeclared(
                        "该主题已被登记，且声明的权限码与本次不同"
                    )
                return
            else:
                raise Conflict("主题正在并发变更，请重试登记")
        _logger.info(
            "topic_declared",
            "主题已登记",
            topic=topic,
            required_code=required_code,
            publisher=publisher,
        )

    async def revoke(self, *, topic: str) -> bool:
        """注销主题并解绑相关订阅。Args: topic。"""
        async with self._database.session() as session:
            removed = await self._topics.delete_by_topic(session, topic)
        await self._unbind_local_subscribers(topic)
        await self._broadcast_revoked(topic)
        _logger.info(
            "topic_revoked", "主题已注销", topic=topic, existed=removed
        )
        return removed

    async def _unbind_local_subscribers(self, topic: str) -> None:
        """解绑本副本上订阅该主题的连接并发送通知。Args: topic。"""
        if self._connections is None:
            return
        unbound = self._connections.unbind_topic(topic)
        if not unbound:
            return
        await asyncio.gather(
            *(
                _notify_revoked(connection, outgoing)
                for connection, outgoing in unbound
            )
        )

    async def _broadcast_revoked(self, topic: str) -> None:
        """向扇出频道广播主题注销事件。Args: topic。"""
        if self._pubsub is None or not self._fanout_channel:
            return
        try:
            await self._pubsub.publish(
                self._fanout_channel,
                {
                    "type": CONTROL_TYPE,
                    "event": CONTROL_EVENT_TOPIC_REVOKED,
                    "topic": topic,
                    TRACEPARENT_KEY: current_traceparent(),
                },
            )
        except Exception as error:
            _logger.warning(
                "topic_revoke_broadcast_failed",
                "主题注销跨副本广播失败，本地副本已完成解绑",
                topic=topic,
                error_type=type(error).__name__,
            )

    async def topics_of(self, publisher: str) -> list[str]:
        """列出指定推送方已登记的全部主题。Args: publisher。"""
        async with self._database.session() as session:
            return await self._topics.list_by_publisher(session, publisher)

    async def authorize(self, *, topic: str, codes: frozenset[str]) -> str:
        """校验权限码集合是否有权订阅主题。Args: topic, codes。"""
        async with self._database.session() as session:
            declaration = await self._topics.get_by_topic(session, topic)
        if declaration is None:
            raise TopicNotDeclared(f"主题 {topic} 未登记")
        if declaration.required_code not in codes:
            raise SubscriptionDenied("没有订阅该主题的权限")
        return declaration.required_code

    async def denied_topics(
        self, *, topics: frozenset[str], codes: frozenset[str]
    ) -> frozenset[str]:
        """筛出当前权限码集合无权订阅的主题。Args: topics, codes。"""
        async with self._database.session() as session:
            declared = await self._topics.required_codes_of(session, topics)
        return frozenset(
            topic for topic in topics if declared.get(topic) not in codes
        )


async def _notify_revoked(connection: Connection, outgoing_topic: str) -> None:
    """向已解绑连接发送主题注销退订通知。Args: connection, outgoing_topic。"""
    try:
        async with asyncio.timeout(SEND_TIMEOUT_S):
            await connection.send(
                {
                    "type": CONTROL_TYPE,
                    "event": "unsubscribed",
                    "topic": outgoing_topic,
                    "reason": REASON_TOPIC_REVOKED,
                }
            )
    except Exception as error:
        _logger.warning(
            "topic_revoke_notify_failed",
            "向已解绑连接发送退订帧失败",
            connection_id=str(connection.id),
            error_type=type(error).__name__,
        )
