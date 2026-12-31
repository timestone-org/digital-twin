"""管理建模运行记录与节点明细的保留期清理及失联运行回收。"""

import asyncio
import contextlib
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import batched

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.objectstore import ObjectStore, ObjectStoreError
from platform_server.apps.modeling.crud import (
    model_version_crud,
    node_run_crud,
    run_crud,
)
from platform_server.apps.modeling.models import ModelingRun
from platform_server.apps.modeling.protocols import ACTIVE_RUN_STATUSES
from platform_server.apps.modeling.services.artifact_store import run_prefix
from platform_server.apps.modeling.services.run_dispatch import (
    INTERRUPTED_REASON,
    ORCHESTRATION_REASON,
)
from platform_server.apps.modeling.services.sessions import Sessions
from platform_server.lease import Lease

_logger = get_logger("platform.modeling.retention")

SWEEP_MAX_RUNS = 2000  # 单轮清理最大处理运行数
SWEEP_BATCH_SIZE = 100  # 单批清理事务记录上限
RETENTION_STATEMENT_TIMEOUT_MS = 30_000  # 维护语句超时毫秒
DEFAULT_SWEEP_BUDGET_S = 300.0  # 单轮清理默认预算秒
ARTIFACT_DELETE_TIMEOUT_S = 10.0  # 单前缀删除超时秒
ARTIFACT_DELETE_CONCURRENCY = 8  # 产物删除并发上限
# 可能残留孤立产物的失败原因
LEFTOVER_REASONS = frozenset({INTERRUPTED_REASON, ORCHESTRATION_REASON})

ContinueGuard = Callable[[], Awaitable[bool]]


@dataclass(frozen=True)
class RetentionOptions:
    """清理的节奏、保留量与批次预算。"""

    keep_per_pipeline: int
    retention_days: int
    stale_minutes: int
    interval_s: float
    batch_size: int = SWEEP_BATCH_SIZE
    sweep_budget_s: float = DEFAULT_SWEEP_BUDGET_S


def _dialect_name(session: object) -> str | None:
    """读取会话方言名称，缺失时返回空。Args: session。"""
    get_bind = getattr(session, "get_bind", None)
    bind = get_bind() if callable(get_bind) else getattr(session, "bind", None)
    dialect = getattr(bind, "dialect", None)
    name = getattr(dialect, "name", None)
    return name if isinstance(name, str) else None


async def _apply_statement_timeout(
    session: AsyncSession, timeout_ms: int
) -> None:
    """设置当前清理事务的语句超时阈值。Args: session, timeout_ms。"""
    if _dialect_name(session) != "postgresql":
        return
    bounded_ms = max(1, int(timeout_ms))
    await session.execute(
        text(f"SET LOCAL statement_timeout = '{bounded_ms}ms'")
    )


def _is_past_deadline(deadline_s: float | None) -> bool:
    """判断是否已到达本轮清理的截止时间。Args: deadline_s。"""
    return (
        deadline_s is not None
        and asyncio.get_running_loop().time() >= deadline_s
    )


async def _can_proceed(
    deadline_s: float | None, should_continue: ContinueGuard | None
) -> bool:
    """检查是否允许继续执行下一批清理。Args: deadline_s, should_continue。"""
    if _is_past_deadline(deadline_s):
        return False
    if should_continue is not None:
        return await should_continue()
    return True


async def converge_pipeline(
    sessions: Sessions,
    *,
    pipeline_id: uuid.UUID,
    keep: int,
    store: ObjectStore | None = None,
) -> int:
    """将指定工作流的节点明细收敛至最近保留次数。

    Args: sessions, pipeline_id, keep, store。
    """
    async with sessions.session() as session:
        await _apply_statement_timeout(session, RETENTION_STATEMENT_TIMEOUT_MS)
        protected = await model_version_crud.deployed_run_ids(
            session, pipeline_id
        )
        stale = await run_crud.ids_beyond_keep(
            session,
            pipeline_id=pipeline_id,
            keep=keep,
            exclude=protected,
            leftover_reasons=LEFTOVER_REASONS,
        )
        removed = 0
        for run_id in stale:
            removed += await node_run_crud.delete_by_run(session, run_id)
    await _drop_artifacts(store, stale)
    return removed


async def sweep_expired(
    sessions: Sessions,
    *,
    options: RetentionOptions,
    store: ObjectStore | None,
    deadline_s: float | None = None,
    should_continue: ContinueGuard | None = None,
) -> int:
    """分批清理过期运行记录及已封存运行的节点明细。

    Args: sessions, options, store, deadline_s, should_continue。
    """
    before = datetime.now(UTC) - timedelta(days=options.retention_days)
    batch_size = max(1, options.batch_size)
    removed = await _sweep_expired_runs(
        sessions,
        before=before,
        batch_size=batch_size,
        store=store,
        deadline_s=deadline_s,
        should_continue=should_continue,
    )
    if await _can_proceed(deadline_s, should_continue):
        await _sweep_expired_details(
            sessions,
            before=before,
            batch_size=batch_size,
            store=store,
            deadline_s=deadline_s,
            should_continue=should_continue,
        )
    return removed


async def _sweep_expired_runs(
    sessions: Sessions,
    *,
    before: datetime,
    batch_size: int,
    store: ObjectStore | None,
    deadline_s: float | None,
    should_continue: ContinueGuard | None,
) -> int:
    """分批删除过期未封存运行并回收其对象产物。

    Args: sessions, before, batch_size, store, deadline_s, should_continue。
    """
    removed = 0
    remaining = SWEEP_MAX_RUNS
    batches = 0
    while remaining > 0:
        if batches > 0 and not await _can_proceed(deadline_s, should_continue):
            break
        limit = min(batch_size, remaining)
        async with sessions.session() as session:
            await _apply_statement_timeout(
                session, RETENTION_STATEMENT_TIMEOUT_MS
            )
            expired = await run_crud.expired_ids(
                session, before=before, limit=limit
            )
            if not expired:
                break
            deleted = await run_crud.delete_by_ids(session, expired)
        if deleted == 0:
            break
        removed += deleted
        remaining -= len(expired)
        batches += 1
        if not await _drop_artifacts(store, expired, deadline_s=deadline_s):
            break
        await asyncio.sleep(0)
        if len(expired) < limit:
            break
    return removed


async def _sweep_expired_details(
    sessions: Sessions,
    *,
    before: datetime,
    batch_size: int,
    store: ObjectStore | None,
    deadline_s: float | None,
    should_continue: ContinueGuard | None,
) -> None:
    """分批删除过期已封存运行的节点明细与临时产物。

    Args: sessions, before, batch_size, store, deadline_s, should_continue。
    """
    remaining = SWEEP_MAX_RUNS
    batches = 0
    while remaining > 0:
        if batches > 0 and not await _can_proceed(deadline_s, should_continue):
            break
        limit = min(batch_size, remaining)
        async with sessions.session() as session:
            await _apply_statement_timeout(
                session, RETENTION_STATEMENT_TIMEOUT_MS
            )
            deployed = await model_version_crud.deployed_run_ids(session, None)
            stale_details = await run_crud.expired_detail_ids(
                session, before=before, exclude=deployed, limit=limit
            )
            if not stale_details:
                break
            deleted = await node_run_crud.delete_by_runs(session, stale_details)
        if deleted == 0:
            break
        remaining -= len(stale_details)
        batches += 1
        if not await _drop_artifacts(
            store, stale_details, deadline_s=deadline_s
        ):
            break
        await asyncio.sleep(0)
        if len(stale_details) < limit:
            break


async def _drop_artifacts(
    store: ObjectStore | None,
    run_ids: Sequence[uuid.UUID],
    *,
    deadline_s: float | None = None,
) -> bool:
    """按并发与时限清理指定运行的存储产物。Args: store, run_ids, deadline_s。"""
    if store is None or not run_ids:
        return True
    for chunk in batched(run_ids, ARTIFACT_DELETE_CONCURRENCY):
        if _is_past_deadline(deadline_s):
            return False
        await asyncio.gather(
            *(_drop_one_prefix(store, run_id) for run_id in chunk)
        )
    return True


async def _drop_one_prefix(store: ObjectStore, run_id: uuid.UUID) -> None:
    """删除单次运行对应的对象存储前缀。Args: store, run_id。"""
    try:
        async with asyncio.timeout(ARTIFACT_DELETE_TIMEOUT_S):
            await store.delete_prefix(run_prefix(str(run_id)))
    except (ObjectStoreError, TimeoutError) as error:
        _logger.warning(
            "modeling_artifact_sweep_failed",
            "运行产物没删掉",
            run_id=str(run_id),
            error=error,
        )


async def reap_stale(
    sessions: Sessions,
    *,
    options: RetentionOptions,
    deadline_s: float | None = None,
    should_continue: ContinueGuard | None = None,
) -> int:
    """回收心跳陈旧的在途运行并置为中断终态。

    Args: sessions, options, deadline_s, should_continue。
    """
    before = datetime.now(UTC) - timedelta(minutes=options.stale_minutes)
    async with sessions.session() as session:
        await _apply_statement_timeout(session, RETENTION_STATEMENT_TIMEOUT_MS)
        stale = await run_crud.stale_ids(
            session, before=before, limit=SWEEP_MAX_RUNS
        )
    if not stale:
        return 0
    reaped = 0
    batch_size = max(1, options.batch_size)
    for index, batch in enumerate(batched(stale, batch_size)):
        if index > 0 and not await _can_proceed(deadline_s, should_continue):
            break
        async with sessions.session() as session:
            await _apply_statement_timeout(
                session, RETENTION_STATEMENT_TIMEOUT_MS
            )
            runs = await run_crud.list_for_update(session, list(batch))
            for run in runs:
                if not _is_still_stale(run, before):
                    continue
                _mark_interrupted(run)
                reaped += 1
        await asyncio.sleep(0)
    return reaped


def _is_still_stale(run: ModelingRun, before: datetime) -> bool:
    """判断运行记录是否仍处于在途且心跳超时状态。Args: run, before。"""
    return (
        run.status in ACTIVE_RUN_STATUSES
        and run.heartbeat_at is not None
        and run.heartbeat_at < before
    )


def _mark_interrupted(run: ModelingRun) -> None:
    """将运行记录标记为执行中断终态。Args: run。"""
    finished = datetime.now(UTC)
    run.status = "failed"
    run.finished_at = finished
    run.error_text = INTERRUPTED_REASON
    if run.started_at is not None:
        run.duration_ms = int(
            (finished - run.started_at).total_seconds() * 1000
        )
    if run.publication_status == "pending":
        run.publication_status = "skipped"
        run.publication_error = "训练已中断，已保留现有发布模型"


class ModelingRetention:
    """周期性回收失联运行并清理过期建模记录。"""

    def __init__(
        self,
        *,
        sessions: Sessions,
        options: RetentionOptions,
        lease: Lease,
        store: ObjectStore | None = None,
    ) -> None:
        """初始化建模保留期清理任务。Args: sessions, options, lease, store。"""
        self._database = sessions
        self._options = options
        self._lease = lease
        self._store = store
        self._stopped = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._is_leader = False

    @property
    def is_leader(self) -> bool:
        """此刻是否持有租约。"""
        return self._is_leader

    def stop(self) -> None:
        """不再开始新一趟或下一批。手上这批仍然走完。"""
        self._stopped.set()

    async def drain(self, timeout_s: float) -> None:
        """等待当前正在执行的清理轮次结束。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "modeling_retention_drain_timeout", "清理未能在宽限期内走完"
            )

    async def release(self) -> None:
        """释放持有的清理任务租约。"""
        if not self._is_leader:
            return
        self._is_leader = False
        await self._lease.release()
        _logger.info("modeling_retention_lease_released", "已让出建模清理租约")

    async def run(self) -> None:
        """持续运行保留期清理调度循环。"""
        while not self._stopped.is_set():
            await self.tick()
            await self._pause(self._options.interval_s)

    async def tick(self) -> None:
        """执行单轮保留期清理任务。"""
        self._idle.clear()
        try:
            if not await self._hold_lease():
                return
            await self._sweep()
        except Exception as error:
            _logger.error(
                "modeling_retention_failed", "清理这一趟失败", error=error
            )
        finally:
            self._idle.set()

    async def _sweep(self) -> None:
        """在时间预算内依次执行失联回收与过期清理。"""
        deadline_s = (
            asyncio.get_running_loop().time() + self._options.sweep_budget_s
        )
        reaped = await reap_stale(
            self._database,
            options=self._options,
            deadline_s=deadline_s,
            should_continue=self._can_continue,
        )
        expired = 0
        if await _can_proceed(deadline_s, self._can_continue):
            expired = await sweep_expired(
                self._database,
                options=self._options,
                store=self._store,
                deadline_s=deadline_s,
                should_continue=self._can_continue,
            )
        if _is_past_deadline(deadline_s):
            _logger.warning(
                "modeling_retention_budget_exhausted",
                "建模保留期清理达到单趟时长上限，剩余记录留到下一趟",
                reaped=reaped,
                expired=expired,
            )
        _logger.info(
            "modeling_retention_swept",
            "建模保留期清理走完一趟",
            reaped=reaped,
            expired=expired,
        )

    async def _can_continue(self) -> bool:
        """判定是否允许继续执行下一批清理。"""
        if self._stopped.is_set():
            return False
        return await self._hold_lease()

    async def _hold_lease(self) -> bool:
        """尝试获取或续期清理任务租约。"""
        if self._is_leader:
            if await self._lease.renew():
                return True
            self._is_leader = False
            _logger.error(
                "modeling_retention_lease_lost", "租约续期失败，立刻停止清理"
            )
            return False
        is_acquired = await self._lease.acquire()
        if is_acquired:
            _logger.info(
                "modeling_retention_lease_acquired",
                "接管建模保留期清理，本副本成为 leader",
            )
        self._is_leader = is_acquired
        return is_acquired

    async def _pause(self, delay_s: float) -> None:
        """等到下一趟，被叫停就提前醒。Args: delay_s。"""
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._stopped.wait(), timeout=delay_s)
