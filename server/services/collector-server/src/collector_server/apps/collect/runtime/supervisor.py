"""选主 + 计划比对 + 收敛：决定哪些会话该活着。

单活与计划的口径见 COLLECT_DESIGN.md §4.4，关停顺序见 §4.5。
"""

import asyncio
import contextlib
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass
from uuid import UUID

from collector_server.apps.collect import tuning
from collector_server.apps.collect.plan.adapt import without_points
from collector_server.apps.collect.plan.store import PlanStore
from collector_server.apps.collect.runtime.session import SourceSession
from collector_server.clock import Clock, utc_now_ms
from collector_server.lease import Lease
from collectwire import COLLECT_LEASE_KEY, PlanSource
from lib.logging import get_logger

_logger = get_logger("collect.supervisor")

# 单活租约的键。⚠ 全系统只有这一个采集主，键名写死在这里而不是配置里：
# 让它可配等于让两套配置各选一个主
LEASE_KEY = COLLECT_LEASE_KEY
# 租约存活期与续期周期。⚠ 续期必须远快于 TTL：一次网络抖动不该丢主，
# 而丢主意味着现场设备上要重建一整轮会话
LEASE_TTL_S = 15
LEASE_RENEW_INTERVAL_S = 5.0
# 拆一条会话最多等多久，过了就取消它的任务。⚠ 一条卡在握手或心跳上的会话
# 不许把收敛与关停一起挂住
DROP_GRACE_S = 10.0
# 计划里覆盖刷新周期时的下限，与 platform 参数目录的最小值同值
MIN_PLAN_REFRESH_S = 5.0

MS_PER_S = 1000

SessionBuilder = Callable[[PlanSource], SourceSession]


@dataclass(frozen=True)
class SnapshotLifecycle:
    """采集租约丢失与正常关停时的快照收尾。"""

    discard: Callable[[], None]
    flush: Callable[[], Awaitable[None]]


@dataclass(frozen=True)
class SupervisorOptions:
    """主循环的节奏。"""

    plan_refresh_interval_s: float
    lease_renew_interval_s: float = LEASE_RENEW_INTERVAL_S
    snapshot: SnapshotLifecycle | None = None


class CollectSupervisor:
    """采集运行时的总控。一个进程一份。"""

    def __init__(
        self,
        *,
        lease: Lease,
        plan: PlanStore,
        builder: SessionBuilder,
        options: SupervisorOptions,
        clock: Clock = utc_now_ms,
    ) -> None:
        """按租约、计划与会话工厂初始化，构造时不做 IO。

        Args: lease, plan, builder, options, clock。
        """
        self._lease = lease
        self._plan = plan
        self._builder = builder
        self._options = options
        self._clock = clock
        self._sessions: dict[UUID, SourceSession] = {}
        self._applied: dict[UUID, PlanSource] = {}
        # ⚠ 强引用：事件循环只持有任务的弱引用，丢了引用的任务可能随时消失
        self._tasks: dict[UUID, asyncio.Task[None]] = {}
        self._loop_task: asyncio.Task[None] | None = None
        self._stopped = asyncio.Event()
        self._wakeup = asyncio.Event()
        self._is_leader = False
        self._has_released_for_shutdown = False
        self._planned_at_ms = 0
        self._needs_convergence = False

    @property
    def is_leader(self) -> bool:
        """此刻是否持有租约。"""
        return self._is_leader

    @property
    def has_released_for_shutdown(self) -> bool:
        """本次是否是在正常关停排空后主动让出的租约。"""
        return self._has_released_for_shutdown

    @property
    def plan(self) -> PlanStore:
        """当前的计划仓。启动自检要靠它拉第一份计划。"""
        return self._plan

    def session_of(self, source_id: UUID) -> SourceSession | None:
        """取一个数据源活着的会话。命令总线要靠它执行浏览与读写。

        Args: source_id。
        """
        return self._sessions.get(source_id)

    def is_online(self, source_id: UUID) -> bool:
        """一个数据源此刻是否连着。没有会话（含丢主拆掉之后）就是没连。

        Args: source_id。
        """
        session = self._sessions.get(source_id)
        return session is not None and session.is_online

    def is_subscribing(self, source_id: UUID) -> bool:
        """一个数据源此刻是否连着且靠订阅取数。归档缓冲补心跳前要问这一句。

        ⚠ 丢主之后必须答否：会话已经拆掉，再补心跳就是一个非 leader 在造行。

        Args: source_id。
        """
        session = self._sessions.get(source_id)
        return session is not None and session.is_subscribing

    async def start(self) -> None:
        """起主循环。"""
        self._stopped.clear()
        self._loop_task = asyncio.create_task(self.run())

    def request_plan_refresh(self) -> None:
        """唤醒主循环以便拉取最新采集计划。"""
        self._wakeup.set()

    async def stop(self) -> None:
        """关停：心跳停 → 拆订阅/轮询 → 让租约。

        ⚠ 让租约排在**拆会话之后**，与 runtime-resilience §8 的通例相反：先
        让位会让热备在我们还握着现场会话时连上去，而重复会话击穿设备的会话
        上限正是本服务的头号故障（ARCHITECTURE §1）。多等的那一小会儿远比
        双份会话便宜。
        """
        self._stopped.set()
        self._wakeup.set()
        await self._stop_loop()
        if not self._is_leader:
            await self._stand_down(is_reported=False)
            return
        # ⚠ 排空前先续一次租约，确保整个拆会话与冲尾窗拥有完整 TTL 预算
        if not await self._hold_lease():
            await self._stand_down(is_reported=False)
            return
        await self._work_under_lease(self._drain())
        if self._is_leader:
            await self._lease.release()
            self._is_leader = False
            self._has_released_for_shutdown = True
            _logger.info("lease_released", "已让出采集租约")

    async def _drain(self) -> None:
        """收完会话的尾窗再让租约。"""
        await self._stand_down(is_reported=True)
        snapshot = self._options.snapshot
        if self._is_leader and snapshot is not None:
            await snapshot.flush()

    async def run(self) -> None:
        """主循环：续约 → 比对计划 → 收敛。

        ⚠ 一拍出错不许带走整个循环：带走了就再也不续租约、也不再收敛，而进程
        还活着、探针还绿着——这是最难察觉的一种停摆。
        """
        while not self._stopped.is_set():
            try:
                await self.tick()
            except Exception as error:
                _logger.error(
                    "supervisor_tick_failed",
                    "主循环这一拍出错，下一拍继续",
                    error_type=type(error).__name__,
                )
            await self._pause(self._options.lease_renew_interval_s)

    async def tick(self) -> None:
        """跑一拍。"""
        is_requested = self._wakeup.is_set()
        self._wakeup.clear()
        was_leader = self._is_leader
        if not await self._hold_lease():
            if was_leader:
                await self._stand_down(is_reported=False)
            return
        if self._is_plan_due(is_forced=is_requested or not was_leader):
            await self._work_under_lease(
                self._refresh_and_converge(is_new_leader=not was_leader)
            )

    async def _refresh_and_converge(self, *, is_new_leader: bool) -> None:
        """拉取计划，对齐仍由当前副本持有的会话。Args: is_new_leader。"""
        is_changed = await self._plan.refresh()
        if is_changed or is_new_leader:
            self._needs_convergence = True
        if self._is_leader and self._needs_convergence:
            self._needs_convergence = not await self.converge()

    async def _work_under_lease(
        self, work: Coroutine[object, object, None]
    ) -> None:
        """拉计划、收敛和关停期间照常续约。

        ⚠ 只在两拍之间续约，热备可能在旧主还握着现场会话时接手。
        续不上先同步撤销读数出口，立刻取消在途工作再拆除会话，不阻塞等待。
        Args: work。
        """
        task = asyncio.create_task(work)
        try:
            while not task.done():
                await asyncio.wait(
                    {task}, timeout=self._options.lease_renew_interval_s
                )
                if not task.done() and not await self._hold_lease():
                    for session in self._sessions.values():
                        session.revoke()
                    await _cancel(task)
                    return
            await task
        finally:
            if not task.done():
                await _cancel(task)
            if not self._is_leader:
                await self._stand_down(is_reported=False)

    async def converge(self) -> bool:
        """让活着的会话与计划一致，返回是否全部完成。"""
        plan = self._plan.current
        if plan is None:
            await self._stand_down(is_reported=True)
            return True
        wanted = {source.source_id: source for source in plan.sources}
        for source_id in list(self._sessions):
            if not self._is_leader:
                return False
            if source_id not in wanted:
                await self._drop(source_id, is_reported=True)
        is_complete = True
        for source in wanted.values():
            if not self._is_leader:
                return False
            try:
                await self._ensure(source)
            except Exception as error:
                is_complete = False
                _logger.error(
                    "source_converge_failed",
                    "数据源会话收敛失败，其余数据源继续处理",
                    source_id=str(source.source_id),
                    error_type=type(error).__name__,
                )
        return is_complete

    async def _ensure(self, source: PlanSource) -> None:
        """按计划里的一个数据源收敛出一条会话。

        Args: source。
        """
        running = self._sessions.get(source.source_id)
        applied = self._applied.get(source.source_id)
        if running is None:
            await self._launch(source)
            return
        is_rebuilt = applied is None or without_points(
            applied
        ) != without_points(source)
        if is_rebuilt:
            # 连接参数变了：整条重建，光换点位救不回来
            running.invalidate_points(
                point.point_code for point in (applied or source).points
            )
            await self._drop(source.source_id, is_reported=True)
            await self._launch(source)
            return
        if applied != source:
            try:
                await running.apply(source)
            except Exception:
                # 原生订阅可能已部分成功，继续在旧会话重试会重复创建监视项。
                running.invalidate_points(
                    point.point_code for point in source.points
                )
                await self._drop(source.source_id, is_reported=True)
                raise
            self._applied[source.source_id] = source

    async def _launch(self, source: PlanSource) -> None:
        """起一条会话。

        Args: source。
        """
        if not self._is_leader or self._stopped.is_set():
            return
        session = self._builder(source)
        self._sessions[source.source_id] = session
        self._applied[source.source_id] = source
        self._tasks[source.source_id] = asyncio.create_task(session.run())
        _logger.info(
            "source_session_started",
            "数据源会话已启动",
            source_id=str(source.source_id),
            protocol=source.protocol,
            point_count=len(source.points),
        )

    async def _drop(self, source_id: UUID, *, is_reported: bool) -> None:
        """拆一条会话，等满宽限还没拆完就取消它的任务。

        Args: source_id, is_reported（拆完是否补报离线；丢主时那一行归新
            leader，不许再写）。
        """
        session = self._sessions.pop(source_id, None)
        task = self._tasks.pop(source_id, None)
        self._applied.pop(source_id, None)
        try:
            async with asyncio.timeout(DROP_GRACE_S):
                if session is not None:
                    await session.stop()
                if task is not None:
                    with contextlib.suppress(asyncio.CancelledError):
                        await task
        except TimeoutError:
            _logger.warning(
                "source_session_stop_timed_out",
                "数据源会话没在宽限内拆完，已强行取消",
                source_id=str(source_id),
            )
            await _cancel(task)
        except asyncio.CancelledError:
            if session is not None:
                session.revoke()
            await _cancel(task)
            raise
        # ⚠ 拆的途中丢了主，这一行就归新 leader 了
        if session is not None and is_reported and self._is_leader:
            await _report_stopped(session)
        _logger.info(
            "source_session_stopped",
            "数据源会话已拆除",
            source_id=str(source_id),
        )

    async def _stand_down(self, *, is_reported: bool) -> None:
        """拆掉全部会话。丢主与关停都走这里。

        Args: is_reported（拆完是否补报离线）。
        """
        for session in self._sessions.values():
            session.revoke()
        for source_id in list(self._sessions):
            await self._drop(source_id, is_reported=is_reported)

    async def _hold_lease(self) -> bool:
        """续或抢租约，返回此刻是不是 leader。

        ⚠ renew-or-die：续不上立刻判非 leader 并停手，把脑裂窗口压在一个 TTL
        之内。Redis 不可达时 `Lease` 一律返回 False，方向同此。
        """
        self._has_released_for_shutdown = False
        if self._is_leader:
            if await self._lease.renew():
                return True
            self._is_leader = False
            snapshot = self._options.snapshot
            if snapshot is not None:
                snapshot.discard()
            _logger.error("lease_lost", "租约续期失败，立刻停止采集并让位")
            return False
        acquired = await self._lease.acquire()
        if acquired and not self._is_leader:
            _logger.info("lease_acquired", "接管采集，本副本成为 leader")
        self._is_leader = acquired
        return acquired

    def _is_plan_due(self, *, is_forced: bool = False) -> bool:
        """按刷新周期判断是否重拉计划。Args: is_forced。"""
        now_ms = self._clock()
        due_ms = int(self._refresh_interval_s() * MS_PER_S)
        if not is_forced and now_ms - self._planned_at_ms < due_ms:
            return False
        self._planned_at_ms = now_ms
        return True

    def _refresh_interval_s(self) -> float:
        """计划刷新周期：计划里的覆盖值优先，环境变量兜底。"""
        override = tuning.float_param(
            self._plan.current,
            tuning.SECTION_COLLECT,
            tuning.KEY_PLAN_REFRESH_S,
        )
        if override is None:
            return self._options.plan_refresh_interval_s
        return max(override, MIN_PLAN_REFRESH_S)

    async def _stop_loop(self) -> None:
        """停主循环并等它退出。"""
        task, self._loop_task = self._loop_task, None
        if task is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def _pause(self, delay_s: float) -> None:
        """等一拍，被叫停就提前醒。

        Args: delay_s。
        """
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._wakeup.wait(), timeout=delay_s)


async def _cancel(task: asyncio.Task[None] | None) -> None:
    """取消一条会话任务并等它退出。

    Args: task。
    """
    if task is None:
        return
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task


async def _report_stopped(session: SourceSession) -> None:
    """补报一条会话已拆。报不上只记日志：拆会话不能因为写运行态失败而中断。

    Args: session。
    """
    try:
        await session.report_stopped()
    except Exception as error:
        _logger.warning(
            "source_state_report_failed",
            "会话已拆，但离线运行态没报上",
            source_id=str(session.source_id),
            error_type=type(error).__name__,
        )
