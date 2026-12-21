"""台账面那几跳跨进程依赖的假件：报脏口、归档库只读面与回填的起跑口。"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from lib.errors import DependencyUnavailable
from lib.testing import InMemoryCache
from platform_server.apps.dataset.services import (
    RECOMPUTE_STATE_PREFIX,
    BackfillJobs,
    BackfillRunner,
    DatasetLatestCache,
    RecomputeRunner,
)
from platform_server.apps.dataset.services.backfill_jobs import (
    BackfillJobState,
)
from platform_server.apps.dataset.services.backfill_plan import BackfillPlan
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.recompute_run import (
    RecomputeJobState,
    run_recompute,
)
from platform_server.apps.dataset.services.sessions import Sessions
from platform_server.container import DatasetParts
from platform_server.lease import Lease
from platform_server.settings import Settings

PREVIOUS_END_MARKER = "WITH ends AS"  # 前驱终点查询判别片段


@dataclass
class FakeSetSink:
    """替代 Redis 的进程内集合登记假件。"""

    sets: dict[str, set[str]] = field(default_factory=dict[str, set[str]])

    async def add_to_set(self, key: str, *members: str) -> None:
        """把成员加进集合。

        Args: key, members。
        """
        self.sets.setdefault(key, set()).update(members)

    def members(self, key: str) -> set[str]:
        """看一眼某个集合里现在有什么。

        Args: key。
        """
        return set(self.sets.get(key, set()))


@dataclass
class FakeHistory:
    """归档库只读查询替身，返回预置分桶与前驱结果并记录查询。"""

    buckets: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )
    previous: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )
    queries: list[tuple[str, dict[str, object]]] = field(
        default_factory=list[tuple[str, dict[str, object]]]
    )

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """按查询种类作答。

        Args: sql, params。
        """
        self.queries.append((sql, dict(params)))
        if PREVIOUS_END_MARKER in sql:
            return self._previous_targets(params)
        return list(self.buckets)

    def _previous_targets(
        self, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """把旧全局 seed 与预置桶序列转换成真实每目标身份的前驱形状。

        Args: params。
        """
        targets = params.get("bucket_starts")
        if not isinstance(targets, list):
            return list(self.previous)
        found: list[dict[str, object]] = []
        for target in targets:
            if isinstance(target, datetime):
                found.extend(self._target_previous(target))
        return found

    def _target_previous(self, target: datetime) -> list[dict[str, object]]:
        """假件按预置数值桶接力；不重实现生产 SQL 的物理区间。

        Args: target。
        """
        previous = {
            (str(row.get("source_id")), str(row.get("point_code"))): row
            for row in self.previous
        }
        for row in self.buckets:
            bucket, end = row.get("bucket_start"), row.get("delta_value")
            if (
                isinstance(bucket, datetime)
                and bucket < target
                and end is not None
            ):
                previous[
                    (str(row.get("source_id")), str(row.get("point_code")))
                ] = {**row, "value_num": end}
        return [{**row, "bucket_start": target} for row in previous.values()]

    def sql_of(self, marker: str) -> str:
        """跑过的查询里第一条含这一段的 SQL。

        Args: marker。
        """
        return next(sql for sql, _ in self.queries if marker in sql)

    def params_of(self, marker: str) -> dict[str, object]:
        """跑过的查询里第一条含这一段的绑定参数。

        Args: marker。
        """
        return next(params for sql, params in self.queries if marker in sql)


@dataclass
class RecordingRunner(BackfillRunner):
    """回填起跑口替身，仅记录发起计划而不调度后台任务。"""

    launched: list[tuple[BackfillPlan, BackfillJobState]] = field(
        default_factory=list[tuple[BackfillPlan, BackfillJobState]]
    )

    def launch(
        self,
        plan: BackfillPlan,
        state: BackfillJobState,
        *,
        token: str,
        batch_timeout_s: float,
    ) -> None:
        """记录补采任务启动请求。

        Args: plan, state, token, batch_timeout_s。
        """
        del token, batch_timeout_s
        self.launched.append((plan, state))


def recording_runner(sessions: Sessions, settings: Settings) -> RecordingRunner:
    """构造仅记录启动请求的补采执行器替身。

    Args: sessions, settings。
    """
    return RecordingRunner(
        sessions=sessions,
        history=FakeHistory(),
        dirty=DatasetDirtyLog(sink=FakeSetSink()),
        jobs=BackfillJobs(store=InMemoryCache()),
        settings=settings,
    )


@dataclass
class RecordingRecomputeRunner(RecomputeRunner):
    """重算起跑口替身，仅记录待执行任务供用例按序驱动。"""

    launched: list[tuple[RecomputeJobState, str]] = field(
        default_factory=list[tuple[RecomputeJobState, str]]
    )

    def launch(self, state: RecomputeJobState, *, token: str) -> None:
        """记一笔就算起过了。

        Args: state, token。
        """
        self.launched.append((state, token))

    async def run_launched(self) -> None:
        """把记下的任务按顺序真跑一遍。"""
        while self.launched:
            state, token = self.launched.pop(0)
            await run_recompute(self.context(token), state)


def recompute_jobs(store: InMemoryCache) -> BackfillJobs:
    """创建重算任务状态读写对象。

    Args: store。
    """
    return BackfillJobs(
        store=store, state_prefix=RECOMPUTE_STATE_PREFIX, label="重算"
    )


@dataclass
class HalfBrokenStore:
    """支持锁操作但写入任务状态固定失败的缓存替身。"""

    cache: InMemoryCache = field(default_factory=InMemoryCache)

    async def get(self, key: str) -> str | None:
        """读取指定键的字符串值。Args: key。"""
        return await self.cache.get(key)

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """模拟任务状态写入失败。Args: key, value, ttl_s。"""
        del key, value, ttl_s
        raise DependencyUnavailable("缓存服务暂时不可用")

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """在键不存在时写入值。Args: key, value, ttl_s。"""
        return await self.cache.set_if_absent(key, value, ttl_s=ttl_s)

    async def renew_if_owner(self, key: str, value: str, *, ttl_s: int) -> bool:
        """在持有者匹配时续期键。Args: key, value, ttl_s。"""
        return await self.cache.renew_if_owner(key, value, ttl_s=ttl_s)

    async def delete_if_owner(
        self, key: str, value: str, *, related_key: str | None = None
    ) -> bool:
        """在持有者匹配时删除键及关联键。Args: key, value, related_key。"""
        return await self.cache.delete_if_owner(
            key, value, related_key=related_key
        )

    async def delete(self, key: str) -> None:
        """删除指定键。Args: key。"""
        await self.cache.delete(key)

    async def exists(self, key: str) -> bool:
        """判断指定键是否存在。Args: key。"""
        return await self.cache.exists(key)


def dataset_parts(
    sessions: Sessions,
    settings: Settings,
    lease: Lease,
    retention_lease: Lease | None = None,
) -> DatasetParts:
    """装配由进程内假件组成的台账依赖集合。

    Args: sessions, settings, lease, retention_lease。
    """
    backfill = recording_runner(sessions, settings)
    store = backfill.jobs.store
    assert isinstance(store, InMemoryCache)
    latest_cache = DatasetLatestCache(store=store)
    dirty = DatasetDirtyLog(sink=FakeSetSink(), invalidator=latest_cache)
    return DatasetParts(
        dirty=dirty,
        latest_cache=latest_cache,
        backfill=backfill,
        recompute=RecordingRecomputeRunner(
            sessions=sessions,
            dirty=dirty,
            jobs=recompute_jobs(store),
            timezone=UTC,
            instance=settings.app_instance,
        ),
        lease=lease,
        retention_lease=lease if retention_lease is None else retention_lease,
        timezone=UTC,
    )
