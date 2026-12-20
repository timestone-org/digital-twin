"""管理本副本持有的连接对象与主题订阅关系。"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime

from lib.logging import get_logger

_logger = get_logger("realtime.connections")

# 向连接发送控制消息的异步回调
type SendFn = Callable[[dict[str, object]], Awaitable[None]]
# 向连接发送已编码 JSON 帧的异步回调
type SendFrameFn = Callable[[str], Awaitable[None]]
# 按指定关闭码断开连接的异步回调
type CloseFn = Callable[[int], Awaitable[None]]
# 连接从注册表移除时的同步回调
type RemoveListener = Callable[[uuid.UUID], None]


@dataclass(frozen=True)
class GrantedTopic:
    """匿名连接持有的单主题授权信息。"""

    ticket_hash: str
    alias: str
    topic: str


@dataclass(frozen=True)
class AnonymousQuota:
    """匿名连接的单副本并发名额上限。"""

    max_total: int
    max_per_ticket: int


@dataclass
class Connection:
    """一条已完成鉴权的客户端连接。"""

    id: uuid.UUID
    user_id: uuid.UUID | None
    codes: frozenset[str]
    expires_at: datetime
    send: SendFn
    send_frame: SendFrameFn
    grant: GrantedTopic | None = None
    reauth_lead_s: float = 60.0
    topics: set[str] = field(default_factory=set[str])
    aliases: dict[str, str] = field(default_factory=dict[str, str])
    close: CloseFn | None = None
    credential_changed: asyncio.Event = field(
        default_factory=asyncio.Event, repr=False, compare=False
    )

    def outgoing_topic(self, topic: str) -> str:
        """返回发送给该连接时使用的对外主题名。Args: topic。"""
        return self.aliases.get(topic, topic)


class ConnectionRegistry:
    """维护本副本的活跃连接与主题订阅关系。"""

    def __init__(self) -> None:
        """初始化空的连接注册表与订阅索引。"""
        self._by_id: dict[uuid.UUID, Connection] = {}
        self._by_topic: dict[str, set[uuid.UUID]] = {}
        self._on_remove: list[RemoveListener] = []
        self._lock = asyncio.Lock()

    def add_remove_listener(self, listener: RemoveListener) -> None:
        """幂等登记连接摘除回调。Args: listener。"""
        if listener not in self._on_remove:
            self._on_remove.append(listener)

    def discard_remove_listener(self, listener: RemoveListener) -> None:
        """移除已登记的连接摘除回调。Args: listener。"""
        if listener in self._on_remove:
            self._on_remove.remove(listener)

    def contains(self, connection_id: uuid.UUID) -> bool:
        """判断连接是否仍在注册表内。Args: connection_id。"""
        return connection_id in self._by_id

    async def add(
        self, connection: Connection, *, quota: AnonymousQuota | None = None
    ) -> bool:
        """登记新连接，名额不足时拒绝并返回 False。Args: connection, quota。"""
        async with self._lock:
            if quota is not None and not self._has_room(
                connection.grant, quota
            ):
                return False
            self._by_id[connection.id] = connection
        return True

    async def has_room(
        self, grant: GrantedTopic | None, quota: AnonymousQuota
    ) -> bool:
        """判断给定授权当前是否仍有可用连接名额。Args: grant, quota。"""
        async with self._lock:
            return self._has_room(grant, quota)

    def _has_room(
        self, grant: GrantedTopic | None, quota: AnonymousQuota
    ) -> bool:
        """校验匿名连接名额是否未达上限。Args: grant, quota。"""
        if grant is None:
            return True
        anonymous = [item for item in self._by_id.values() if item.grant]
        if len(anonymous) >= quota.max_total:
            return False
        same = sum(
            1
            for item in anonymous
            if item.grant is not None
            and item.grant.ticket_hash == grant.ticket_hash
        )
        return same < quota.max_per_ticket

    async def remove(self, connection_id: uuid.UUID) -> bool:
        """摘除连接及其订阅记录并触发摘除回调。Args: connection_id。"""
        async with self._lock:
            connection = self._by_id.pop(connection_id, None)
            if connection is None:
                return False
            for topic in connection.topics:
                holders = self._by_topic.get(topic)
                if holders is None:
                    continue
                holders.discard(connection_id)
                if not holders:
                    del self._by_topic[topic]
            listeners = tuple(self._on_remove)
        for notify in listeners:
            notify(connection_id)
        return True

    async def bind(
        self, connection_id: uuid.UUID, topic: str, *, alias: str | None = None
    ) -> None:
        """幂等绑定连接与主题订阅关系。Args: connection_id, topic, alias。"""
        async with self._lock:
            connection = self._by_id.get(connection_id)
            if connection is None:
                return
            connection.topics.add(topic)
            if alias is not None:
                connection.aliases[topic] = alias
            self._by_topic.setdefault(topic, set()).add(connection_id)

    async def unbind(self, connection_id: uuid.UUID, topic: str) -> None:
        """解除连接与指定主题的订阅关系。Args: connection_id, topic。"""
        async with self._lock:
            connection = self._by_id.get(connection_id)
            if connection is not None:
                connection.topics.discard(topic)
                connection.aliases.pop(topic, None)
            holders = self._by_topic.get(topic)
            if holders is None:
                return
            holders.discard(connection_id)
            if not holders:
                del self._by_topic[topic]

    async def unbind_topic(
        self, topic: str
    ) -> tuple[tuple[Connection, str], ...]:
        """批量解除主题的全部订阅并返回连接及对外主题名。Args: topic。"""
        async with self._lock:
            holders = self._by_topic.pop(topic, None)
            if not holders:
                return ()
            unbound: list[tuple[Connection, str]] = []
            for connection_id in holders:
                connection = self._by_id.get(connection_id)
                if connection is None:
                    continue
                outgoing = connection.outgoing_topic(topic)
                connection.topics.discard(topic)
                connection.aliases.pop(topic, None)
                unbound.append((connection, outgoing))
            return tuple(unbound)

    async def subscribers(self, topic: str) -> tuple[Connection, ...]:
        """返回指定主题的订阅连接快照。Args: topic。"""
        async with self._lock:
            holders = self._by_topic.get(topic, set())
            return tuple(
                self._by_id[item] for item in holders if item in self._by_id
            )

    async def get(self, connection_id: uuid.UUID) -> Connection | None:
        """按连接标识查询活跃连接。Args: connection_id。"""
        async with self._lock:
            return self._by_id.get(connection_id)

    async def all_connections(self) -> tuple[Connection, ...]:
        """返回本副本当前全部活跃连接快照。"""
        async with self._lock:
            return tuple(self._by_id.values())

    async def anonymous(self) -> tuple[Connection, ...]:
        """返回本副本当前全部匿名连接快照。"""
        async with self._lock:
            return tuple(
                item for item in self._by_id.values() if item.grant is not None
            )

    async def close_all(self) -> None:
        """清空全部连接与订阅记录并通知摘除回调。"""
        async with self._lock:
            removed_ids = tuple(self._by_id)
            self._by_id.clear()
            self._by_topic.clear()
            listeners = tuple(self._on_remove)
        for connection_id in removed_ids:
            for notify in listeners:
                notify(connection_id)
        _logger.info(
            "connection_registry_cleared",
            "连接索引已清空",
            connections=len(removed_ids),
        )
