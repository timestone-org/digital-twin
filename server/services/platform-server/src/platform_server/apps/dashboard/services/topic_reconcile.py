"""提供大屏实时主题登记状态的对账能力。"""

import uuid

from lib.logging import get_logger
from platform_server.apps.dashboard.services.publish_plan import (
    DashboardIndex,
)
from platform_server.apps.dashboard.services.topics import (
    PUBLISHER_NAME,
    TOPIC_REQUIRED_CODE,
    topic_of,
)
from platform_server.realtime import TopicRegistrar

_logger = get_logger("platform.dashboard.topics")


class TopicReconciler:
    """负责使实时主题登记状态与大屏列表保持一致。"""

    def __init__(
        self, *, dashboards: DashboardIndex, realtime: TopicRegistrar
    ) -> None:
        """初始化主题对账器。

        Args: dashboards, realtime。
        """
        self._dashboards = dashboards
        self._realtime = realtime

    async def reconcile(self) -> tuple[int, int]:
        """补齐缺失主题并注销多余主题。"""
        live = await self._dashboards.live_ids()
        expected = {topic_of(dashboard_id) for dashboard_id in live}
        listed = await self._realtime.topics(PUBLISHER_NAME)
        if listed is None:
            return 0, 0
        actual = set(listed)
        declared = await self._declare_missing(live, actual)
        revoked = await self._revoke_extra(expected, actual)
        _logger.info(
            "dashboard_topics_reconciled",
            "大屏主题对账完成",
            dashboards=len(live),
            declared=declared,
            revoked=revoked,
        )
        return declared, revoked

    async def _declare_missing(
        self, live: list[uuid.UUID], actual: set[str]
    ) -> int:
        """为缺失主题的大屏补齐主题登记。

        Args: live, actual。
        """
        missing = [
            dashboard_id
            for dashboard_id in live
            if topic_of(dashboard_id) not in actual
        ]
        declared = 0
        for dashboard_id in missing:
            is_declared = await self._realtime.declare(
                topic=topic_of(dashboard_id),
                required_code=TOPIC_REQUIRED_CODE,
                publisher=PUBLISHER_NAME,
            )
            declared += int(is_declared)
        return declared

    async def _revoke_extra(self, expected: set[str], actual: set[str]) -> int:
        """注销已无对应大屏的多余主题。

        Args: expected, actual。
        """
        revoked = 0
        for topic in sorted(actual - expected):
            revoked += int(await self._realtime.revoke(topic))
        return revoked
