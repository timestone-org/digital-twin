"""订阅关系的数据访问。"""

import uuid

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import delete_matching, upsert_do_nothing
from realtime_hub.apps.channel.models import Subscription


class SubscriptionCrud:
    """管理订阅关系记录的持久化访问。"""

    async def subscribe(
        self,
        session: AsyncSession,
        *,
        connection_id: uuid.UUID,
        user_id: uuid.UUID | None,
        topic: str,
        replica: str,
    ) -> None:
        """幂等登记订阅记录。

        Args: session, connection_id, user_id, topic, replica。
        """
        await upsert_do_nothing(
            session,
            Subscription,
            {
                "connection_id": connection_id,
                "user_id": user_id,
                "topic": topic,
                "replica": replica,
            },
            constraint="uq_subscription_connection_topic",
        )

    async def unsubscribe(
        self, session: AsyncSession, *, connection_id: uuid.UUID, topic: str
    ) -> None:
        """幂等删除指定连接对主题的订阅记录。

        Args: session, connection_id, topic。
        """
        await session.execute(
            delete(Subscription).where(
                Subscription.connection_id == connection_id,
                Subscription.topic == topic,
            )
        )

    async def drop_connection(
        self, session: AsyncSession, connection_id: uuid.UUID
    ) -> None:
        """删除指定连接的全部订阅记录。

        Args: session, connection_id。
        """
        await session.execute(
            delete(Subscription).where(
                Subscription.connection_id == connection_id
            )
        )

    async def drop_replica(self, session: AsyncSession, replica: str) -> int:
        """删除指定副本残留的全部订阅记录并返回删除行数。

        Args: session, replica。
        """
        return await delete_matching(
            session, Subscription, (Subscription.replica == replica,)
        )
