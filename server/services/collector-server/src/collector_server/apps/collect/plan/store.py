"""维护采集计划的进程内存缓存与版本变更比对。"""

from typing import Protocol

from collector_server.apps.collect.errors import PlanUnavailable
from collectwire import CollectPlan
from lib.logging import get_logger

_logger = get_logger("collect.plan.store")


class PlanFetcher(Protocol):
    """定义全量采集计划拉取接口。"""

    async def fetch(self) -> CollectPlan:
        """拉取一次全量采集计划。"""
        ...


class PlanStore:
    """维护当前生效的采集计划与连续拉取失败计数。"""

    def __init__(self, *, fetcher: PlanFetcher) -> None:
        """初始化采集计划存储。

        Args: fetcher。
        """
        self._fetcher = fetcher
        self._plan: CollectPlan | None = None
        self._consecutive_failures = 0

    @property
    def current(self) -> CollectPlan | None:
        """返回当前有效的采集计划，拉取失败后为空。"""
        return self._plan

    @property
    def consecutive_failures(self) -> int:
        """返回连续拉取失败次数。"""
        return self._consecutive_failures

    async def refresh(self) -> bool:
        """拉取最新计划并比对版本，返回是否需要重新收敛。"""
        try:
            fetched = await self._fetcher.fetch()
        except PlanUnavailable:
            had_plan = self._plan is not None
            self._plan = None
            self._consecutive_failures += 1
            _logger.error(
                "plan_unavailable",
                "拿不到采集计划",
                consecutive_failures=self._consecutive_failures,
            )
            return had_plan
        self._consecutive_failures = 0
        if self._plan is not None and self._plan.version == fetched.version:
            return False
        self._plan = fetched
        _logger.info(
            "plan_applied",
            "采集计划已更新",
            plan_version=fetched.version,
            source_count=len(fetched.sources),
        )
        return True
