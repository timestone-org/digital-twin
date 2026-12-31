"""提供实例列表与实时中心已登记主题之间的对账服务。"""

import uuid

from lib.db import Database
from lib.logging import get_logger
from opcua_server.apps.instance.crud import instance_crud
from opcua_server.apps.instance.services.realtime import (
    RealtimeClient,
    topic_of,
)

_logger = get_logger("opcua.topic_reconcile")


class TopicReconciler:
    """对齐实时中心主题集合与实例记录。"""

    def __init__(self, *, database: Database, realtime: RealtimeClient) -> None:
        """初始化主题对账器。Args: database, realtime。"""
        self._database = database
        self._realtime = realtime

    async def reconcile(self) -> tuple[int, int]:
        """补齐缺失主题并清理多余主题，返回补齐与清理数量。"""
        async with self._database.session() as session:
            live = await instance_crud.all_ids(session)
        expected = {topic_of(instance_id) for instance_id in live}
        actual = set(await self._realtime.topics())
        declared = await self._declare_missing(live, actual)
        revoked = await self._revoke_extra(expected, actual)
        _logger.info(
            "topics_reconciled",
            "主题对账完成",
            instances=len(live),
            declared=declared,
            revoked=revoked,
        )
        return declared, revoked

    async def _declare_missing(
        self, live: list[uuid.UUID], actual: set[str]
    ) -> int:
        """为缺失实时主题的实例补做登记。Args: live, actual。"""
        missing = [
            instance_id
            for instance_id in live
            if topic_of(instance_id) not in actual
        ]
        declared = 0
        for instance_id in missing:
            if await self._realtime.declare(instance_id):
                declared += 1
        return declared

    async def _revoke_extra(self, expected: set[str], actual: set[str]) -> int:
        """注销不再对应现有实例的多余主题。Args: expected, actual。"""
        revoked = 0
        for topic in sorted(actual - expected):
            if await self._realtime.revoke_topic(topic):
                revoked += 1
        return revoked
