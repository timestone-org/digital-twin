"""提供回填集成用例共用的相对时间轴与执行辅助能力。"""

import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

import httpx
from conftest import AppContext

from integration.dataset_helpers import ArchiveWriter, Sample, create_table
from lib.utils.timeutils import utcnow
from platform_server.apps.collect.services import ReadOnlyHistorySource
from platform_server.apps.dataset.crud import table_crud
from platform_server.apps.dataset.schemas import BackfillStartIn
from platform_server.apps.dataset.services import backfill_service
from platform_server.apps.dataset.services.backfill_jobs import (
    BackfillJobs,
    BackfillJobState,
)
from platform_server.apps.dataset.services.backfill_plan import (
    PlanLimits,
    plan_backfill,
)
from platform_server.apps.dataset.services.backfill_run import (
    BackfillContext,
    run_backfill,
)
from platform_server.apps.dataset.services.backfill_service import (
    BackfillRunner,
    initial_state,
)
from platform_server.apps.dataset.services.buckets import (
    bucket_interval,
    bucket_start,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.sessions import Sessions

SHANGHAI = "Asia/Shanghai"  # 测试默认时区
HOUR = timedelta(hours=1)  # 小时时间跨度
HOUR_MS = 3_600_000  # 小时毫秒数
POINT = "meter_kwh"  # 默认测试点位编码
# 回填接口路径模板
BACKFILL_URL = "/api/v1/platform/dataset-tables/{table_id}/backfill"


def backfill_url(table_id: str) -> str:
    """生成指定台账的回填接口地址。Args: table_id。"""
    return BACKFILL_URL.format(table_id=table_id)


def current_bucket() -> datetime:
    """返回当前时刻所在的小时桶起始时间。"""
    return bucket_start(
        utcnow(), interval=bucket_interval(HOUR_MS), timezone=SHANGHAI
    )


def bucket_ago(hours: int) -> datetime:
    """返回相对当前桶向前偏移指定小时数的时间桶。Args: hours。"""
    return current_bucket() - hours * HOUR


async def aggregate_table(
    client: httpx.AsyncClient, **overrides: Any
) -> dict[str, Any]:
    """创建按小时聚合的测试台账。Args: client, overrides。"""
    return await create_table(
        client,
        collect_mode="aggregate",
        collect_interval_ms=HOUR_MS,
        **overrides,
    )


@dataclass(frozen=True)
class Backfiller:
    """封装回填任务启动、直接执行与状态读取的测试辅助器。"""

    context: AppContext
    archive: ArchiveWriter
    stopped: asyncio.Event = field(default_factory=asyncio.Event)
    # 单批执行超时秒数
    batch_timeout_s: float = 60.0

    async def start(
        self, table_id: str, *, since: datetime, until: datetime
    ) -> dict[str, Any]:
        """启动回填任务并等待执行结束后返回进度状态。

        Args: table_id, since, until。
        """
        runner = self.runner()
        started = await backfill_service.start_backfill(
            self.context.session,
            runner,
            table_id=uuid.UUID(table_id),
            payload=BackfillStartIn(since=since, until=until),
        )
        assert started.status == "running", started.message
        await runner.drain(timeout_s=60)
        found = await backfill_service.read_progress(
            self.context.session, runner.jobs, table_id=uuid.UUID(table_id)
        )
        assert found is not None
        return found.model_dump()

    async def run_now(
        self, table_id: str, *, since: datetime, until: datetime
    ) -> BackfillJobState:
        """直接执行回填任务并返回最终状态。Args: table_id, since, until。"""
        table = await table_crud.get(self.context.session, uuid.UUID(table_id))
        assert table is not None
        now = utcnow()
        plan = plan_backfill(
            table,
            since=since,
            until=until,
            now=now,
            limits=PlanLimits(
                timezone=SHANGHAI,
                retention_days=None,
                recompute_tail_buckets=2,
            ),
        )
        state = initial_state(table, plan, (since, until), now)
        await run_backfill(self.job_context(), plan, state)
        return state

    def runner(self) -> BackfillRunner:
        """构造用于测试环境的回填启动器。"""
        return BackfillRunner(
            sessions=self.sessions,
            history=ReadOnlyHistorySource(database=self.archive.database),
            dirty=DatasetDirtyLog(sink=self.context.dirty),
            jobs=self.jobs,
            settings=self.context.backfill.settings,
        )

    def job_context(self) -> BackfillContext:
        """构造单次回填执行上下文。"""
        return BackfillContext(
            sessions=self.sessions,
            history=ReadOnlyHistorySource(database=self.archive.database),
            dirty=DatasetDirtyLog(sink=self.context.dirty),
            jobs=self.jobs,
            token="test-token",
            batch_timeout_s=self.batch_timeout_s,
            stopped=self.stopped,
        )

    @property
    def jobs(self) -> BackfillJobs:
        """返回当前测试环境的回填任务状态存储。"""
        return self.context.backfill.jobs

    @property
    def sessions(self) -> Sessions:
        """返回当前测试环境的会话工厂。"""
        return self.context.backfill.sessions


async def seed(
    archive: ArchiveWriter,
    bucket: datetime,
    *values: float,
    minute: int = 5,
) -> None:
    """向指定时间桶写入一组测试读数。Args: archive, bucket, values, minute。"""
    await archive.write(
        POINT,
        [
            Sample(
                ts=bucket + timedelta(minutes=minute + 10 * index),
                value_num=value,
            )
            for index, value in enumerate(values)
        ],
    )
