"""主题声明的数据访问。"""

from datetime import datetime
from typing import Any, cast

from sqlalchemy import func, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    CrudBase,
    RowLockMode,
    delete_matching,
    dialect_name_of,
    insert_if_absent,
    lock_rows,
)
from realtime_hub.apps.channel.models import TopicDeclaration


class TopicCrud(CrudBase[TopicDeclaration]):
    """管理主题声明记录的持久化访问。"""

    def __init__(self) -> None:
        """初始化主题声明数据访问对象。"""
        super().__init__(TopicDeclaration)

    async def get_by_topic(
        self,
        session: AsyncSession,
        topic: str,
        *,
        should_lock_key_share: bool = False,
    ) -> TopicDeclaration | None:
        """按主题名查询主题声明。

        Args: session, topic, should_lock_key_share。
        """
        statement = select(TopicDeclaration).where(
            TopicDeclaration.topic == topic
        )
        if should_lock_key_share:
            statement = lock_rows(
                statement,
                dialect_name=dialect_name_of(session),
                mode=RowLockMode.KEY_SHARED,
            )
        result = await session.execute(statement)
        return result.scalars().one_or_none()

    async def required_codes_of(
        self, session: AsyncSession, topics: frozenset[str]
    ) -> dict[str, str]:
        """批量查询指定主题各自声明的权限码。

        Args: session, topics。
        """
        if not topics:
            return {}
        statement = select(
            TopicDeclaration.topic, TopicDeclaration.required_code
        ).where(TopicDeclaration.topic.in_(topics))
        result = await session.execute(statement)
        return dict(result.tuples().all())

    async def insert_if_absent(
        self,
        session: AsyncSession,
        *,
        topic: str,
        required_code: str,
        publisher: str,
    ) -> bool:
        """幂等插入主题声明并返回是否新插入。

        Args: session, topic, required_code, publisher。
        """
        return await insert_if_absent(
            session,
            TopicDeclaration,
            {
                "topic": topic,
                "required_code": required_code,
                "publisher": publisher,
            },
            index_elements=[TopicDeclaration.topic],
        )

    async def list_by_publisher(
        self, session: AsyncSession, publisher: str
    ) -> list[str]:
        """查询指定推送方登记的全部主题名称。

        Args: session, publisher。
        """
        result = await session.execute(
            select(TopicDeclaration.topic)
            .where(TopicDeclaration.publisher == publisher)
            .order_by(TopicDeclaration.topic)
        )
        return list(result.scalars().all())

    async def current_seq(
        self, session: AsyncSession, topic: str
    ) -> int | None:
        """读取指定主题当前序号而不递增，主题不存在时返回空。

        Args: session, topic。
        """
        statement = select(TopicDeclaration.seq).where(
            TopicDeclaration.topic == topic
        )
        result = await session.execute(statement)
        return result.scalar_one_or_none()

    async def bump_seq(
        self, session: AsyncSession, topic: str, *, now: datetime
    ) -> int | None:
        """递增并返回指定主题的新序号，主题不存在时返回空。

        Args: session, topic, now。
        """
        dialect_name = dialect_name_of(session)
        if dialect_name == "postgresql":
            statement = (
                update(TopicDeclaration)
                .where(TopicDeclaration.topic == topic)
                .values(
                    seq=TopicDeclaration.seq + 1,
                    last_published_at=now,
                )
                .returning(TopicDeclaration.seq)
            )
            result = await session.execute(statement)
            return result.scalar_one_or_none()
        if dialect_name in {"mysql", "mariadb"}:
            mysql_update = (
                update(TopicDeclaration)
                .where(TopicDeclaration.topic == topic)
                .values(
                    seq=func.last_insert_id(TopicDeclaration.seq + 1),
                    last_published_at=now,
                )
            )
            cursor = cast(
                "CursorResult[Any]", await session.execute(mysql_update)
            )
            if not cursor.rowcount:
                return None
            last_id = cursor.lastrowid
            if last_id and last_id > 0:
                return int(last_id)
            return await self.current_seq(session, topic)
        locked = lock_rows(
            select(TopicDeclaration.seq).where(TopicDeclaration.topic == topic),
            dialect_name=dialect_name,
            mode=RowLockMode.EXCLUSIVE,
        )
        current = await session.scalar(locked)
        if current is None:
            return None
        next_seq = int(current) + 1
        await session.execute(
            update(TopicDeclaration)
            .where(TopicDeclaration.topic == topic)
            .values(seq=next_seq, last_published_at=now)
        )
        return next_seq

    async def delete_by_topic(self, session: AsyncSession, topic: str) -> bool:
        """删除指定主题声明并返回是否存在。

        Args: session, topic。
        """
        deleted = await delete_matching(
            session, TopicDeclaration, (TopicDeclaration.topic == topic,)
        )
        return deleted > 0
