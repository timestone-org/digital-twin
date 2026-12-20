"""管理匿名票据对主题的授权登记、注销与查询。"""

import hashlib

from sqlalchemy.exc import IntegrityError

from lib.db import Database
from lib.logging import get_logger
from realtime_hub.apps.channel.crud import PublicGrantCrud, TopicCrud
from realtime_hub.apps.channel.errors import TopicNotDeclared

_logger = get_logger("realtime.grants")
_TOPIC_FK_CONSTRAINT = "fk_public_grant_topic"  # 主题外键约束名
_PG_FK_VIOLATION_SQLSTATE = "23503"  # PostgreSQL 外键违约状态码


def ticket_fingerprint(ticket: str) -> str:
    """计算匿名票据对应的指纹摘要。Args: ticket。"""
    return hashlib.sha256(ticket.encode("utf-8")).hexdigest()


class PublicGrantRegistry:
    """提供匿名票据授权的登记、注销与查询服务。"""

    def __init__(
        self,
        *,
        database: Database,
        grants: PublicGrantCrud,
        topics: TopicCrud,
    ) -> None:
        """初始化匿名授权服务依赖。Args: database, grants, topics。"""
        self._database = database
        self._grants = grants
        self._topics = topics

    async def declare(
        self, *, ticket_hash: str, topic: str, publisher: str
    ) -> None:
        """幂等登记票据对主题的匿名订阅授权。

        Args: ticket_hash, topic, publisher。
        """
        try:
            async with self._database.session() as session:
                declaration = await self._topics.get_by_topic(
                    session, topic, should_lock_key_share=True
                )
                if declaration is None:
                    raise TopicNotDeclared(f"主题 {topic} 未登记")
                await self._grants.upsert(
                    session,
                    ticket_hash=ticket_hash,
                    topic=topic,
                    publisher=publisher,
                )
        except IntegrityError as error:
            if _is_topic_fk_violation(error):
                raise TopicNotDeclared(f"主题 {topic} 未登记") from error
            raise
        _logger.info(
            "public_grant_declared",
            "匿名授权已登记",
            topic=topic,
            publisher=publisher,
        )

    async def revoke(self, *, ticket_hash: str) -> bool:
        """注销票据授权并返回是否存在被删除记录。Args: ticket_hash。"""
        async with self._database.session() as session:
            return await self._grants.delete_by_hash(session, ticket_hash)

    async def hashes_of(self, publisher: str) -> list[str]:
        """列出指定推送方名下的全部票据指纹。Args: publisher。"""
        async with self._database.session() as session:
            return await self._grants.list_by_publisher(session, publisher)

    async def resolve(self, ticket: str) -> str | None:
        """解析票据当前获准订阅的主题名。Args: ticket。"""
        async with self._database.session() as session:
            return await self._grants.topic_of(
                session, ticket_fingerprint(ticket)
            )

    async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
        """查询指纹集合中仍有效的授权及其主题。Args: ticket_hashes。"""
        async with self._database.session() as session:
            return await self._grants.alive(session, sorted(ticket_hashes))


def _is_topic_fk_violation(error: IntegrityError) -> bool:
    """判断异常是否由主题外键约束违约引发。Args: error。"""
    candidates = (error.orig, getattr(error.orig, "__cause__", None))
    for item in candidates:
        if item is None:
            continue
        constraint = getattr(item, "constraint_name", None)
        if constraint == _TOPIC_FK_CONSTRAINT:
            return True
        if constraint is None and (
            getattr(item, "sqlstate", None) == _PG_FK_VIOLATION_SQLSTATE
            or getattr(item, "pgcode", None) == _PG_FK_VIOLATION_SQLSTATE
        ):
            return True
    return _TOPIC_FK_CONSTRAINT in str(error.orig)
