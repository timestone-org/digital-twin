"""主题声明的数据访问。"""

from datetime import datetime

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from realtime_hub.apps.channel.models import TopicDeclaration


class TopicCrud(CrudBase[TopicDeclaration]):
    """`topic_declaration` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(TopicDeclaration)

    async def get_by_topic(
        self,
        session: AsyncSession,
        topic: str,
        *,
        should_lock_key_share: bool = False,
    ) -> TopicDeclaration | None:
        """按主题名取声明。主题名唯一，它是这张表的自然键。

        Args: session, topic, should_lock_key_share（锁父行防并发注销）。
        """
        statement = select(TopicDeclaration).where(
            TopicDeclaration.topic == topic
        )
        if should_lock_key_share:
            statement = statement.with_for_update(read=True, key_share=True)
        result = await session.execute(statement)
        return result.scalars().one_or_none()

    async def required_codes_of(
        self, session: AsyncSession, topics: frozenset[str]
    ) -> dict[str, str]:
        """一批主题各自声明的码，一条 `IN` 查询；未登记的主题不在结果里。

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
        """登记一条声明；主题已存在时什么都不做。返回是否真的插入了一行。

        ⚠ 走 `ON CONFLICT DO NOTHING` 而不是「先查再插」：建实例的登记与对账
        并发时，先查再插会在提交那一刻撞唯一约束，幂等的重复登记变成 500。

        Args: session, topic, required_code, publisher。
        """
        statement = (
            insert(TopicDeclaration)
            .values(
                topic=topic, required_code=required_code, publisher=publisher
            )
            .on_conflict_do_nothing(index_elements=[TopicDeclaration.topic])
            .returning(TopicDeclaration.id)
        )
        result = await session.execute(statement)
        return result.scalar_one_or_none() is not None

    async def list_by_publisher(
        self, session: AsyncSession, publisher: str
    ) -> list[str]:
        """某个推送方登记的全部主题。对账用。

        ⚠ 只给主题名，不给声明的码：调用方要的是「我这边还有哪些主题挂着」，
        给更多列只会让它顺手拿去做别的判断，而那份数据的真源在它自己手里。

        Args: session, publisher。
        """
        result = await session.execute(
            select(TopicDeclaration.topic)
            .where(TopicDeclaration.publisher == publisher)
            .order_by(TopicDeclaration.topic)
        )
        return list(result.scalars().all())

    async def bump_seq(
        self, session: AsyncSession, topic: str, *, now: datetime
    ) -> int | None:
        """自增并返回该主题的新 seq；主题不存在返回 None。

        ⚠ 必须是**一条** `UPDATE … RETURNING`：先读后写会在两个副本同时推送
        时读到同一个旧值，于是两条消息带着同一个 seq 发出去——客户端据 seq
        发现丢帧，重号比丢号更糟，它会把后一条当成重复而丢弃。
        ⚠ 同理不能用 ORM 的属性赋值：那是「读进内存 +1 再写回」。

        Args: session, topic, now（本次推送的时刻）。
        """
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

    async def delete_by_topic(self, session: AsyncSession, topic: str) -> bool:
        """按主题名删除声明；订阅由外键级联跟着走。返回是否真的删掉了一行。

        ⚠ 必须是单条 `DELETE ... RETURNING`：先查再删在并发注销时会发出
        SAWarning 并让两次调用都返回 True，破坏推送方对账语义。

        Args: session, topic。
        """
        statement = (
            delete(TopicDeclaration)
            .where(TopicDeclaration.topic == topic)
            .returning(TopicDeclaration.id)
        )
        result = await session.execute(statement)
        return result.scalar_one_or_none() is not None
