"""负责将实时通道中的采集主题登记与数据源清单对齐（ADR-0007）。"""

import uuid
from dataclasses import dataclass
from typing import Protocol

from lib.db import Database
from lib.logging import get_logger
from platform_server.apps.collect.crud import source_crud
from platform_server.apps.collect.services.topics import (
    PUBLISHER_NAME,
    declare_source,
    topic_of,
)
from platform_server.realtime import TopicRegistrar

_logger = get_logger("platform.collect.topics")


class SourceIndex(Protocol):
    """数据源标识清单的只读查询接口。"""

    async def live_ids(self) -> list[uuid.UUID]:
        """返回当前全部数据源标识。"""
        ...


@dataclass(frozen=True)
class DatabaseSourceIndex:
    """从数据库读取全部数据源标识的清单实现。"""

    database: Database

    async def live_ids(self) -> list[uuid.UUID]:
        """返回当前全部数据源标识。"""
        async with self.database.session() as session:
            return [row.id for row in await source_crud.list_all(session)]


class CollectTopicReconciler:
    """执行采集主题的补登记与多余注销对账。"""

    def __init__(
        self, *, sources: SourceIndex, realtime: TopicRegistrar
    ) -> None:
        """初始化主题对账器及其依赖。Args: sources, realtime。"""
        self._sources = sources
        self._realtime = realtime

    async def reconcile(self) -> tuple[int, int]:
        """对齐数据源清单与已登记主题，返回补齐与注销数量。"""
        live = await self._sources.live_ids()
        expected = {topic_of(source_id) for source_id in live}
        listed = await self._realtime.topics(PUBLISHER_NAME)
        if listed is None:
            return 0, 0
        actual = set(listed)
        declared = await self._declare_missing(live, actual)
        revoked = await self._revoke_extra(expected, actual)
        _logger.info(
            "collect_topics_reconciled",
            "采集主题对账完成",
            sources=len(live),
            declared=declared,
            revoked=revoked,
        )
        return declared, revoked

    async def _declare_missing(
        self, live: list[uuid.UUID], actual: set[str]
    ) -> int:
        """为缺失主题的数据源补办登记。Args: live, actual。"""
        declared = 0
        for source_id in live:
            if topic_of(source_id) in actual:
                continue
            declared += int(await declare_source(self._realtime, source_id))
        return declared

    async def _revoke_extra(self, expected: set[str], actual: set[str]) -> int:
        """注销已不在数据源清单中的多余主题。Args: expected, actual。"""
        revoked = 0
        for topic in sorted(actual - expected):
            revoked += int(await self._realtime.revoke(topic))
        return revoked
