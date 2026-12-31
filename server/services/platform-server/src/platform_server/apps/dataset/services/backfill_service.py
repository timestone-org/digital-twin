"""提供历史回填任务的启动、进度查询、取消与生命周期管理能力。"""

import asyncio
import contextlib
import uuid
from dataclasses import dataclass, field
from datetime import datetime

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.utils.ids import uuid7
from lib.utils.timeutils import format_rfc3339, utcnow
from platform_server.apps.collect.services import point_service
from platform_server.apps.dataset.crud import column_crud
from platform_server.apps.dataset.errors import (
    DatasetBackfillBusy,
    DatasetBackfillNotRunning,
    DatasetBackfillUnreadable,
)
from platform_server.apps.dataset.models import DatasetTable
from platform_server.apps.dataset.schemas.backfill import (
    BackfillJobOut,
    BackfillStartIn,
)
from platform_server.apps.dataset.services.aggregate import HistoryReader
from platform_server.apps.dataset.services.backfill_jobs import (
    STATUS_RUNNING,
    BackfillJobs,
    BackfillJobState,
)
from platform_server.apps.dataset.services.backfill_plan import (
    RAW_PATH,
    BackfillPlan,
    PlanLimits,
    plan_backfill,
)
from platform_server.apps.dataset.services.backfill_run import (
    BackfillContext,
    run_backfill,
)
from platform_server.apps.dataset.services.collect_run import point_columns
from platform_server.apps.dataset.services.collector import knobs_of
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.sessions import Sessions
from platform_server.apps.dataset.services.table_service import require_table
from platform_server.apps.runtime_params.services import (
    SECTION_DATASET,
    param_service,
)
from platform_server.settings import Settings

_logger = get_logger("platform.dataset.backfill")


@dataclass
class BackfillRunner:
    """管理后台回填任务的启动、停机通知与任务引用生命周期。"""

    sessions: Sessions
    history: HistoryReader
    dirty: DatasetDirtyLog
    jobs: BackfillJobs
    # 运行配置与实例标识
    settings: Settings
    tasks: dict[uuid.UUID, asyncio.Task[None]] = field(
        default_factory=dict[uuid.UUID, "asyncio.Task[None]"]
    )
    stopped: asyncio.Event = field(default_factory=asyncio.Event)

    def launch(
        self,
        plan: BackfillPlan,
        state: BackfillJobState,
        *,
        token: str,
        batch_timeout_s: float,
    ) -> None:
        """启动指定台账的后台回填任务。

        Args: plan, state, token, batch_timeout_s。
        """
        table_id = uuid.UUID(state.table_id)
        task = asyncio.create_task(
            run_backfill(
                BackfillContext(
                    sessions=self.sessions,
                    history=self.history,
                    dirty=self.dirty,
                    jobs=self.jobs,
                    token=token,
                    batch_timeout_s=batch_timeout_s,
                    stopped=self.stopped,
                ),
                plan,
                state,
            ),
            name=f"dataset-backfill-{table_id.hex}",
        )
        self.tasks[table_id] = task
        task.add_done_callback(lambda _task: self.tasks.pop(table_id, None))

    def stop(self) -> None:
        """向运行中的回填任务发出停止信号。"""
        self.stopped.set()

    async def drain(self, timeout_s: float) -> None:
        """在指定超时时间内等待进行中的回填任务收尾。

        Args: timeout_s。
        """
        running = [task for task in self.tasks.values() if not task.done()]
        if not running:
            return
        with contextlib.suppress(TimeoutError):
            await asyncio.wait(running, timeout=timeout_s)


async def start_backfill(
    session: AsyncSession,
    runner: BackfillRunner,
    *,
    table_id: uuid.UUID,
    payload: BackfillStartIn,
) -> BackfillJobOut:
    """校验请求、生成回填计划并启动后台任务。

    Args: session, runner, table_id, payload。
    """
    settings = runner.settings
    table = await require_table(session, table_id)
    knobs = await _knobs_of(session, table, settings)
    now = utcnow()
    plan = plan_backfill(
        table,
        since=payload.since,
        until=payload.until,
        now=now,
        limits=knobs.limits,
    )
    token = f"{settings.app_instance}:{uuid7().hex}"
    if not await runner.jobs.claim(table_id, token):
        raise DatasetBackfillBusy(
            f"台账「{table.code}」已经有一个回填或重算在跑，"
            "等它结束、或者先取消回填（DELETE 同一路径）"
        )
    state = initial_state(table, plan, (payload.since, payload.until), now)
    await _record(runner, state, token=token, at=now)
    runner.launch(
        plan, state, token=token, batch_timeout_s=knobs.batch_timeout_s
    )
    _logger.info(
        "dataset_backfill_started",
        "回填任务已起",
        table_code=table.code,
        buckets=plan.total_buckets,
        is_clamped=plan.is_clamped,
    )
    return BackfillJobOut.model_validate(state)


async def _record(
    runner: BackfillRunner,
    state: BackfillJobState,
    *,
    token: str,
    at: datetime,
) -> None:
    """清除遗留取消标志并写入初始任务状态。

    Args: runner, state, token, at。
    """
    table_id = uuid.UUID(state.table_id)
    try:
        await runner.jobs.clear_cancel(table_id)
        await runner.jobs.write(state, at=at)
    except Exception:
        with contextlib.suppress(Exception):
            await runner.jobs.release(table_id, token)
        raise


async def read_progress(
    session: AsyncSession, jobs: BackfillJobs, *, table_id: uuid.UUID
) -> BackfillJobOut | None:
    """查询指定台账当前的回填进度。

    Args: session, jobs, table_id。
    """
    await require_table(session, table_id)
    found = await jobs.read(table_id)
    return None if found is None else _to_out(found)


async def cancel_backfill(
    session: AsyncSession, jobs: BackfillJobs, *, table_id: uuid.UUID
) -> BackfillJobOut:
    """为指定台账的运行中回填任务发起取消请求。

    Args: session, jobs, table_id。
    """
    await require_table(session, table_id)
    found = await jobs.read(table_id)
    if found is None or found.get("status") != STATUS_RUNNING:
        raise DatasetBackfillNotRunning("这张台账当前没有正在跑的回填任务")
    await jobs.request_cancel(table_id)
    _logger.info(
        "dataset_backfill_cancel_requested",
        "回填收到取消请求，当前这批跑完即停",
        table_id=str(table_id),
    )
    return _to_out(found)


@dataclass(frozen=True)
class _Knobs:
    """封装单次回填任务使用的裁剪限制与单批预算。"""

    limits: PlanLimits
    batch_timeout_s: float


async def _knobs_of(
    session: AsyncSession, table: DatasetTable, settings: Settings
) -> _Knobs:
    """获取指定台账回填所需的运行参数与保留期限制。

    Args: session, table, settings。
    """
    values = await param_service.effective_values(
        session, settings=settings, section=SECTION_DATASET
    )
    knobs = knobs_of(values, settings)
    columns = await column_crud.list_by_table(session, table.id)
    points = [
        (column.source_id, column.point_code)
        for column in point_columns(table, columns)
    ]
    return _Knobs(
        limits=PlanLimits(
            timezone=settings.dataset_bucket_timezone,
            retention_days=await point_service.strictest_retention_days(
                session, points=points
            ),
            recompute_tail_buckets=knobs.limits.recompute_tail_buckets,
        ),
        batch_timeout_s=knobs.table_timeout_s,
    )


def initial_state(
    table: DatasetTable,
    plan: BackfillPlan,
    requested: tuple[datetime, datetime],
    now: datetime,
) -> BackfillJobState:
    """构造回填任务启动时的初始状态对象。

    Args: table, plan, requested, now。
    """
    since, until = requested
    return BackfillJobState(
        table_id=str(table.id),
        table_code=table.code,
        status=STATUS_RUNNING,
        interval_ms=table.collect_interval_ms,
        since=plan.first,
        until=plan.last,
        requested_since=since,
        requested_until=until,
        is_clamped=plan.is_clamped,
        fast_path=RAW_PATH,
        total_buckets=plan.total_buckets,
        started_at=now,
        updated_at=now,
        notes=list(plan.notes),
        message=(
            f"已开始回填 {plan.total_buckets} 个桶"
            f"（{format_rfc3339(plan.first)} 起）"
        ),
    )


def _to_out(payload: dict[str, object]) -> BackfillJobOut:
    """将存储中的任务状态字典校验并转换为响应模型。

    Args: payload。
    """
    try:
        return BackfillJobOut.model_validate(payload)
    except ValidationError as error:
        raise DatasetBackfillUnreadable(
            "回填进度暂时读不出来，请稍后再看"
        ) from error
