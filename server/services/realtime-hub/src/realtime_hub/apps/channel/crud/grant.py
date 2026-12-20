"""匿名授权的数据访问。"""

from collections.abc import Sequence

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from realtime_hub.apps.channel.models import PublicGrant


class PublicGrantCrud(CrudBase[PublicGrant]):
    """管理匿名授权记录的持久化访问。"""

    def __init__(self) -> None:
        """初始化匿名授权数据访问对象。"""
        super().__init__(PublicGrant)

    async def upsert(
        self,
        session: AsyncSession,
        *,
        ticket_hash: str,
        topic: str,
        publisher: str,
    ) -> None:
        """幂等登记或更新匿名授权记录。

        Args: session, ticket_hash, topic, publisher。
        """
        statement = (
            insert(PublicGrant)
            .values(ticket_hash=ticket_hash, topic=topic, publisher=publisher)
            .on_conflict_do_update(
                index_elements=[PublicGrant.ticket_hash],
                set_={"topic": topic, "publisher": publisher},
            )
        )
        await session.execute(statement)

    async def topic_of(
        self, session: AsyncSession, ticket_hash: str
    ) -> str | None:
        """查询票据指纹当前授权的主题。

        Args: session, ticket_hash。
        """
        rows = await session.execute(
            select(PublicGrant.topic).where(
                PublicGrant.ticket_hash == ticket_hash
            )
        )
        return rows.scalars().one_or_none()

    async def alive(
        self, session: AsyncSession, ticket_hashes: Sequence[str]
    ) -> dict[str, str]:
        """批量查询有效票据指纹对应的主题映射。

        Args: session, ticket_hashes。
        """
        if not ticket_hashes:
            return {}
        rows = await session.execute(
            select(PublicGrant.ticket_hash, PublicGrant.topic).where(
                PublicGrant.ticket_hash.in_(list(ticket_hashes))
            )
        )
        return {row.ticket_hash: row.topic for row in rows.all()}

    async def list_by_publisher(
        self, session: AsyncSession, publisher: str
    ) -> list[str]:
        """查询指定推送方名下的全部票据指纹。

        Args: session, publisher。
        """
        rows = await session.execute(
            select(PublicGrant.ticket_hash)
            .where(PublicGrant.publisher == publisher)
            .order_by(PublicGrant.ticket_hash)
        )
        return list(rows.scalars().all())

    async def delete_by_hash(
        self, session: AsyncSession, ticket_hash: str
    ) -> bool:
        """删除指定票据指纹的授权记录并返回是否存在。

        Args: session, ticket_hash。
        """
        condition = PublicGrant.ticket_hash == ticket_hash
        counted = await session.execute(
            select(func.count()).select_from(PublicGrant).where(condition)
        )
        existed = int(counted.scalar_one()) > 0
        await session.execute(delete(PublicGrant).where(condition))
        return existed
