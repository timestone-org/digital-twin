"""提供订阅关系持久化的记录与清理服务。"""

import uuid

from lib.db import Database
from realtime_hub.apps.channel.crud import SubscriptionCrud


class SubscriptionJournal:
    """持久化连接与主题订阅关系的日志服务。"""

    def __init__(
        self, *, database: Database, crud: SubscriptionCrud, replica: str
    ) -> None:
        """初始化订阅日志服务依赖。Args: database, crud, replica。"""
        self._database = database
        self._crud = crud
        self._replica = replica

    async def record(
        self, *, connection_id: uuid.UUID, user_id: uuid.UUID | None, topic: str
    ) -> None:
        """幂等记录一条订阅关系。Args: connection_id, user_id, topic。"""
        async with self._database.session() as session:
            await self._crud.subscribe(
                session,
                connection_id=connection_id,
                user_id=user_id,
                topic=topic,
                replica=self._replica,
            )

    async def forget(self, *, connection_id: uuid.UUID, topic: str) -> None:
        """删除指定的订阅关系记录。Args: connection_id, topic。"""
        async with self._database.session() as session:
            await self._crud.unsubscribe(
                session, connection_id=connection_id, topic=topic
            )

    async def forget_all(self, connection_id: uuid.UUID) -> None:
        """删除指定连接的全部订阅关系记录。Args: connection_id。"""
        async with self._database.session() as session:
            await self._crud.drop_connection(session, connection_id)

    async def drop_replica(self) -> int:
        """清理本副本残留的全部订阅关系记录。"""
        async with self._database.session() as session:
            return await self._crud.drop_replica(session, self._replica)
