"""提供公开大屏匿名订阅授权与发布状态的对账能力。"""

import hashlib
import uuid
from dataclasses import dataclass
from typing import Protocol

from lib.db import Database
from lib.logging import get_logger
from platform_server.apps.dashboard.crud import publish_crud
from platform_server.apps.dashboard.services.topics import (
    PUBLISHER_NAME,
    topic_of,
)
from platform_server.realtime import PublicGrantRegistrar

_logger = get_logger("platform.dashboard.grants")


def ticket_fingerprint(public_token: str) -> str:
    """生成公开令牌对应的摘要指纹。

    Args: public_token。
    """
    return hashlib.sha256(public_token.encode("utf-8")).hexdigest()


class PublishedIndex(Protocol):
    """定义已发布大屏及其公开令牌的只读查询协议。"""

    async def published(self) -> list[tuple[uuid.UUID, str]]:
        """返回当前处于公开状态的大屏标识及公开令牌列表。"""
        ...


@dataclass(frozen=True)
class DatabasePublishedIndex:
    """提供基于业务数据库的已发布大屏清单查询。"""

    database: Database

    async def published(self) -> list[tuple[uuid.UUID, str]]:
        """查询当前处于公开状态的大屏标识及公开令牌列表。"""
        async with self.database.session() as session:
            return await publish_crud.published_dashboards(session)


class PublicGrantReconciler:
    """负责将匿名订阅授权状态与大屏发布状态对齐。"""

    def __init__(
        self, *, dashboards: PublishedIndex, realtime: PublicGrantRegistrar
    ) -> None:
        """初始化匿名订阅授权对账器。

        Args: dashboards, realtime。
        """
        self._dashboards = dashboards
        self._realtime = realtime

    async def reconcile(self) -> tuple[int, int]:
        """补齐缺失的匿名订阅授权并注销已失效的授权。"""
        published = await self._dashboards.published()
        expected = {
            ticket_fingerprint(token): topic_of(dashboard_id)
            for dashboard_id, token in published
        }
        listed = await self._realtime.grants(PUBLISHER_NAME)
        if listed is None:
            return 0, 0
        actual = set(listed)
        declared = await self._declare_missing(expected, actual)
        revoked = await self._revoke_extra(expected, actual)
        _logger.info(
            "public_grants_reconciled",
            "匿名授权对账完成",
            published=len(published),
            declared=declared,
            revoked=revoked,
        )
        return declared, revoked

    async def _declare_missing(
        self, expected: dict[str, str], actual: set[str]
    ) -> int:
        """为尚未登记的已发布大屏补充匿名订阅授权。

        Args: expected, actual。
        """
        declared = 0
        for ticket_hash, topic in sorted(expected.items()):
            if ticket_hash in actual:
                continue
            declared += int(
                await self._realtime.declare_grant(
                    ticket_hash=ticket_hash,
                    topic=topic,
                    publisher=PUBLISHER_NAME,
                )
            )
        return declared

    async def _revoke_extra(
        self, expected: dict[str, str], actual: set[str]
    ) -> int:
        """注销已撤回但仍存在的匿名订阅授权。

        Args: expected, actual。
        """
        revoked = 0
        for ticket_hash in sorted(actual - set(expected)):
            revoked += int(await self._realtime.revoke_grant(ticket_hash))
        return revoked
