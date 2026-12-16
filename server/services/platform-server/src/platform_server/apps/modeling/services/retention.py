"""建模的两层清理：节点明细按次数收敛，运行记录按天数过期。

两层分开是因为成本差着量级：一次运行的中间结果是 MB 级，运行行是几百字节。
删了明细的老运行**仍然在历史列表里看得见**，只是点不开中间结果。
⚠ 二进制产物跟着运行明细一起清，且**先删库行、再删对象**：反过来的话，一次
数据库回滚会留下一批指着不存在的键的行，而那要到有人点开时才发现。
⚠ 已发布过模型版本的运行**既不删、也不占保留名额**——让它们参与计数会把还想
留着的那 20 次实验提前挤出去（docs/MODELING_DESIGN.md §6.5）。
⚠ 夜间清理循环必须持有单活租约（renew-or-die），按有界小批提交并仅在数据库
事务提交之后清理对象存储，避免多副本并发抢删与 2s 主池语句超时中断。
"""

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

# 一趟最多收多少条，防一次扫死一张表
SWEEP_MAX_RUNS = 2000
# 单批事务处理上限：保持短事务，避免长持锁与主池语句超时
SWEEP_BATCH_SIZE = 100
# PostgreSQL 维护批删语句超时（毫秒）；与热路径 2s 池默认分离
RETENTION_STATEMENT_TIMEOUT_MS = 30_000
# 单轮清理总墙钟预算（秒），避免拖过租约或阻塞停机窗口
DEFAULT_SWEEP_BUDGET_S = 300.0
# 对象存储单前缀删除超时（秒）与并发上限
ARTIFACT_DELETE_TIMEOUT_S = 10.0
ARTIFACT_DELETE_CONCURRENCY = 8
# 只有编排半路断掉的运行会留下没有节点行的字节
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
    """读取会话底层方言名；测试替身无绑定时返回 None。Args: session。"""
    get_bind = getattr(session, "get_bind", None)
    bind = get_bind() if callable(get_bind) else getattr(session, "bind", None)
    dialect = getattr(bind, "dialect", None)
    name = getattr(dialect, "name", None)
    return name if isinstance(name, str) else None


async def _apply_statement_timeout(
    session: AsyncSession, timeout_ms: int
) -> None:
    """仅在 PostgreSQL 当前事务内放宽语句超时，兼容 SQLite L1 单测。

    Args: session, timeout_ms。
    """
    if _dialect_name(session) != "postgresql":
        return
    bounded_ms = max(1, int(timeout_ms))
    await session.execute(
        text(f"SET LOCAL statement_timeout = '{bounded_ms}ms'")
    )


def _is_past_deadline(deadline_s: float | None) -> bool:
    return (
        deadline_s is not None
        and asyncio.get_running_loop().time() >= deadline_s
    )


async def _can_proceed(
    deadline_s: float | None, should_continue: ContinueGuard | None
) -> bool:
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
    """把一条流水线的节点级明细收敛到最近 `keep` 次运行，回删了几条。

    ⚠ 每次运行结束时调一次就够，不必另起定时任务：删的永远是「这条流水线的
    老运行」，范围有界。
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
    """分小批删掉过期未封存运行，并回收过期已封存运行的节点明细与临时产物。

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
    """按有界小批删除过期运行，每批提交后在事务外清理对应对象前缀。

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
    """按有界小批删除已封存过期运行的节点明细，并在事务提交后清对象前缀。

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
    """按并发上限与单前缀超时删除运行产物；预算耗尽返回 False。

    ⚠ 删不掉只记一条日志、不让整趟清理失败：库行已经没了，留下的字节是垃圾而
    不是错误；为它把清理循环停掉的代价大得多。
    ⚠ 已发布的运行不会走到这里——它们被 `published` 排除在外，而它们的产物
    发布时已经搬到版本自己的键下了。
    Args: store, run_ids, deadline_s。
    """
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
    """删除单次运行的对象存储前缀，带显式超时。Args: store, run_id。"""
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
    """把心跳陈旧、状态却还在途的运行分小批落成终态，回处理了几条。

    ⚠ 不落终态的话，那条部分唯一索引会把这条流水线**永久**锁在「已有运行在途」
    上——用户再也发不起第二次，而界面上那次运行看起来一直在跑。
    ⚠ 按小批加行锁重读：取名单之后才落定、或刚续上心跳的运行不能被改回 failed。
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
    """行锁内再判一次：还在途且心跳仍然陈旧。

    Args: run, before。
    """
    return (
        run.status in ACTIVE_RUN_STATUSES
        and run.heartbeat_at is not None
        and run.heartbeat_at < before
    )


def _mark_interrupted(run: ModelingRun) -> None:
    """落成「上一次执行中断」的终态，连同时长与待发布的那一笔。

    Args: run。
    """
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
    """夜间清理循环：持单活租约，按小批收敛陈旧运行与过期记录。"""

    def __init__(
        self,
        *,
        sessions: Sessions,
        options: RetentionOptions,
        lease: Lease,
        store: ObjectStore | None = None,
    ) -> None:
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
        """等手上那趟走完。

        Args: timeout_s。
        """
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "modeling_retention_drain_timeout", "清理未能在宽限期内走完"
            )

    async def release(self) -> None:
        """让租约。持有才让，且让完就不再是 leader。"""
        if not self._is_leader:
            return
        self._is_leader = False
        await self._lease.release()
        _logger.info("modeling_retention_lease_released", "已让出建模清理租约")

    async def run(self) -> None:
        """常驻循环。⚠ 偶发错误记录后继续，否则一次抖动会让清理永久停止。"""
        while not self._stopped.is_set():
            await self.tick()
            await self._pause(self._options.interval_s)

    async def tick(self) -> None:
        """跑一趟：续或抢租约 → 在时长预算内分批清理。"""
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
        """批间守卫：未叫停且租约续期成功才继续下一批（renew-or-die）。"""
        if self._stopped.is_set():
            return False
        return await self._hold_lease()

    async def _hold_lease(self) -> bool:
        """续或抢租约，返回此刻是不是 leader（Redis 不可达一律判否）。"""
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
