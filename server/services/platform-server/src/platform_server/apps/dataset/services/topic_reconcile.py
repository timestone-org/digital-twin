"""负责将实时通道中的台账主题登记与现存台账清单对齐。"""

import uuid
from dataclasses import dataclass
from typing import Protocol

from lib.db import Database
from lib.logging import get_logger
from platform_server.apps.dataset.crud import table_crud
from platform_server.apps.dataset.services.topics import (
    PUBLISHER_NAME,
    declare_table,
    topic_of,
)
from platform_server.realtime import TopicRegistrar

_logger = get_logger("platform.dataset.topics")


class TableIndex(Protocol):
    """台账标识清单的只读查询接口。"""

    async def live_ids(self) -> list[uuid.UUID]:
        """返回当前全部台账标识。"""
        ...


@dataclass(frozen=True)
class DatabaseTableIndex:
    """从业务数据库读取全部台账标识的清单实现。"""

    database: Database

    async def live_ids(self) -> list[uuid.UUID]:
        """返回当前全部台账标识。"""
        async with self.database.session() as session:
            return [row.id for row in await table_crud.list_all(session)]


class DatasetTopicReconciler:
    """执行台账主题的补登记与多余注销对账。"""

    def __init__(self, *, tables: TableIndex, realtime: TopicRegistrar) -> None:
        """初始化台账主题对账器。Args: tables, realtime。"""
        self._tables = tables
        self._realtime = realtime

    async def reconcile(self) -> tuple[int, int]:
        """对齐台账清单与已登记主题，返回补齐与注销数量。"""
        live = await self._tables.live_ids()
        expected = {topic_of(table_id) for table_id in live}
        listed = await self._realtime.topics(PUBLISHER_NAME)
        if listed is None:
            return 0, 0
        actual = set(listed)
        declared = await self._declare_missing(live, actual)
        revoked = await self._revoke_extra(expected, actual)
        _logger.info(
            "dataset_topics_reconciled",
            "台账主题对账完成",
            tables=len(live),
            declared=declared,
            revoked=revoked,
        )
        return declared, revoked

    async def _declare_missing(
        self, live: list[uuid.UUID], actual: set[str]
    ) -> int:
        """为缺失主题的台账补办登记。Args: live, actual。"""
        declared = 0
        for table_id in live:
            if topic_of(table_id) in actual:
                continue
            declared += int(await declare_table(self._realtime, table_id))
        return declared

    async def _revoke_extra(self, expected: set[str], actual: set[str]) -> int:
        """注销已删除台账遗留的多余主题。Args: expected, actual。"""
        revoked = 0
        for topic in sorted(actual - expected):
            revoked += int(await self._realtime.revoke(topic))
        return revoked
