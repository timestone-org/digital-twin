"""提供每日增量任务的定时调度与异步消费循环。"""

import asyncio
import contextlib
from dataclasses import dataclass
from datetime import date, timedelta

from lib.db import Database
from lib.errors import DependencyUnavailable
from lib.logging import (
    bind_log_context,
    get_logger,
    parse_traceparent,
    reset_log_context,
)
from lib.stream import StreamEntry, StreamGroup, StreamLike
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.services import ac_daily_queue
from platform_server.apps.hvac.services.ac_shutdown_daily import (
    append_shutdown_day,
    rooms_with_current_shutdown_batch,
)
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
)
from platform_server.apps.hvac.services.ac_startup_daily import (
    DAILY_RUN_APPENDED,
    DailyRun,
    append_day,
    local_today,
    rooms_with_current_batch,
)
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
)
from platform_server.lease import Lease

_logger = get_logger("platform.hvac.ac_daily_worker")


@dataclass(frozen=True)
class SchedulerOptions:
    """日增量调度器运行参数。"""

    target: StreamGroup
    interval_s: float
    timezone: str


class DailyScheduler:
    """按日为已有当前批次的房间投递增量任务。"""

    def __init__(
        self,
        *,
        database: Database,
        stream: StreamLike,
        lease: Lease,
        options: SchedulerOptions,
    ) -> None:
        """初始化日增量调度器。

        Args: database, stream, lease, options。
        """
        self._database = database
        self._stream = stream
        self._lease = lease
        self._options = options
        self._stopped = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._is_leader = False
        self._last_day: date | None = None

    @property
    def is_leader(self) -> bool:
        """返回当前实例是否持有调度领导权。"""
        return self._is_leader

    async def run(self) -> None:
        """运行日增量调度常驻循环。"""
        while not self._stopped.is_set():
            self._idle.clear()
            try:
                await self.tick()
            except Exception as error:
                _logger.error(
                    "ac_daily_tick_failed",
                    "日增量调度这一拍出错，下一拍继续",
                    error=error,
                )
            finally:
                self._idle.set()
            await self._pause(self._options.interval_s)

    async def tick(self) -> None:
        """执行单次调度检查并在跨天时入队任务。"""
        if not await self._hold_lease():
            return
        today = local_today(self._options.timezone, now=utcnow())
        if self._last_day == today:
            return
        yesterday = today - timedelta(days=1)
        await self._enqueue(yesterday)
        self._last_day = today

    def stop(self) -> None:
        """停止接收新的调度周期。"""
        self._stopped.set()

    async def drain(self, timeout_s: float) -> None:
        """等待当前在途调度周期结束。

        Args: timeout_s。
        """
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._idle.wait(), timeout=timeout_s)

    async def release(self) -> None:
        """释放当前持有的调度租约。"""
        if not self._is_leader:
            return
        self._is_leader = False
        await self._lease.release()
        _logger.info("ac_daily_lease_released", "已让出日增量调度租约")

    async def _enqueue(self, day: date) -> None:
        """为指定业务日期有当前批次的房间投递任务。

        Args: day。
        """
        async with self._database.session() as session:
            startup_rooms = await rooms_with_current_batch(session)
            shutdown_rooms = await rooms_with_current_shutdown_batch(session)
        rooms = sorted(set(startup_rooms) | set(shutdown_rooms))
        if not rooms:
            _logger.info(
                "ac_daily_nothing_to_enqueue",
                "没有任何房间有当前批次，今天不入队",
                business_date=str(day),
            )
            return
        messages = [ac_daily_queue.build(room_id, day) for room_id in rooms]
        await ac_daily_queue.publish_daily(
            self._stream, target=self._options.target, messages=messages
        )
        _logger.info(
            "ac_daily_enqueued",
            "日增量任务已入队",
            business_date=str(day),
            room_count=len(rooms),
        )

    async def _hold_lease(self) -> bool:
        """续期或竞争调度租约并返回是否持有领导权。"""
        if self._is_leader:
            if await self._lease.renew():
                return True
            self._is_leader = False
            _logger.error("ac_daily_lease_lost", "租约续期失败，停止入队")
            return False
        is_acquired = await self._lease.acquire()
        if is_acquired:
            _logger.info(
                "ac_daily_lease_acquired",
                "接管日增量调度，本副本成为 leader",
            )
        self._is_leader = is_acquired
        return is_acquired

    async def _pause(self, delay_s: float) -> None:
        """等待指定间隔或响应停止信号提前唤醒。

        Args: delay_s。
        """
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._stopped.wait(), timeout=delay_s)


@dataclass(frozen=True)
class DailyConsumerOptions:
    """日增量消费者运行参数。"""

    target: StreamGroup
    prefetch: int
    block_ms: int
    claim_idle_ms: int
    run_timeout_s: float
    timezone: str


class DailyConsumer:
    """从任务流消费并执行每日增量抽取任务。"""

    def __init__(
        self,
        *,
        database: Database,
        stream: StreamLike,
        context: ExtractionContext,
        options: DailyConsumerOptions,
        shutdown_context: ShutdownExtractionContext | None = None,
    ) -> None:
        """初始化日增量消费者。

        Args: database, stream, context, options, shutdown_context。
        """
        self._database = database
        self._stream = stream
        self._context = context
        self._shutdown_context = shutdown_context
        self._options = options
        self._is_stopping = False
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """停止领取新的增量任务消息。"""
        self._is_stopping = True

    async def drain(self, timeout_s: float) -> None:
        """等待当前处理中的任务在超时内完成。

        Args: timeout_s。
        """
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "ac_daily_drain_timeout",
                "在途的日增量未能在宽限期内跑完，未确认的消息会被重新认领",
            )

    async def run(self) -> None:
        """运行日增量消费常驻循环。"""
        await self._stream.ensure_group(self._options.target)
        _logger.info(
            "ac_daily_worker_started",
            "日增量消费者已就绪",
            stream=self._options.target.stream,
            group=self._options.target.group,
        )
        while not self._is_stopping:
            await self._tick()

    async def _tick(self) -> None:
        """拉取一批任务消息并逐条处理。"""
        try:
            entries = await self._fetch()
        except DependencyUnavailable as error:
            _logger.warning("ac_daily_fetch_failed", "取消息失败", error=error)
            await asyncio.sleep(self._options.block_ms / 1000)
            return
        for entry in entries:
            if self._is_stopping:
                return
            await self._handle(entry)

    async def _fetch(self) -> list[StreamEntry]:
        """从任务流拉取待处理的增量任务条目。"""
        options = self._options
        claimed = await self._stream.claim_stale(
            options.target,
            min_idle_ms=options.claim_idle_ms,
            count=options.prefetch,
        )
        if claimed:
            return claimed
        return await self._stream.read_group(
            options.target, count=options.prefetch, block_ms=options.block_ms
        )

    async def _handle(self, entry: StreamEntry) -> None:
        """处理单条任务消息并在完成后确认。

        Args: entry。
        """
        self._idle.clear()
        message = ac_daily_queue.decode(entry.fields)
        token = bind_log_context(
            trace_id=parse_traceparent(entry.fields.get("traceparent"))
        )
        try:
            if message is None:
                _logger.error(
                    "ac_daily_message_unreadable",
                    "读不懂的队列消息，直接确认丢弃",
                    entry_id=entry.entry_id,
                )
            else:
                await self._process(message)
            await self._stream.ack(self._options.target, entry.entry_id)
        finally:
            reset_log_context(token)
            self._idle.set()

    async def _process(self, message: ac_daily_queue.DailyMessage) -> None:
        """在超时预算内独立执行开机与关机日增量任务并记录结果。

        Args: message。
        """
        await self._process_startup(message)
        if self._shutdown_context is not None:
            await self._process_shutdown(message, self._shutdown_context)

    async def _process_startup(
        self, message: ac_daily_queue.DailyMessage
    ) -> None:
        try:
            async with asyncio.timeout(self._options.run_timeout_s):
                run = await self._run_one(message)
        except Exception as error:
            _logger.error(
                "ac_daily_run_failed",
                "日增量抽取抛出异常，这一天没有补进去",
                room_id=str(message.room_id),
                business_date=str(message.business_date),
                error=error,
            )
            return
        _log_run(message, run)

    async def _process_shutdown(
        self,
        message: ac_daily_queue.DailyMessage,
        context: ShutdownExtractionContext,
    ) -> None:
        try:
            async with asyncio.timeout(self._options.run_timeout_s):
                run = await append_shutdown_day(
                    self._database,
                    context,
                    room_id=message.room_id,
                    day=message.business_date,
                    timezone=self._options.timezone,
                )
        except Exception as error:
            _logger.error(
                "ac_shutdown_daily_run_failed",
                "关机日增量抽取抛出异常，这一天没有补进去",
                room_id=str(message.room_id),
                business_date=str(message.business_date),
                error=error,
            )
            return
        _log_shutdown_run(message, run)

    async def _run_one(self, message: ac_daily_queue.DailyMessage) -> DailyRun:
        """执行指定房间与日期的增量抽取。Args: message。"""
        return await append_day(
            self._database,
            self._context,
            room_id=message.room_id,
            day=message.business_date,
            timezone=self._options.timezone,
        )


def _log_run(message: ac_daily_queue.DailyMessage, run: DailyRun) -> None:
    """记录单日增量抽取的执行结果日志。

    Args: message, run。
    """
    common = {
        "room_id": str(message.room_id),
        "business_date": str(message.business_date),
    }
    if run.outcome == DAILY_RUN_APPENDED:
        _logger.info(
            "ac_daily_appended",
            "当天的开机事件已补进当前批次",
            appended=run.appended,
            replaced=run.replaced,
            **common,
        )
        return
    _logger.warning(
        "ac_daily_skipped",
        "这一天没有补进去",
        reason=run.reason,
        **common,
    )


def _log_shutdown_run(
    message: ac_daily_queue.DailyMessage, run: DailyRun
) -> None:
    common = {
        "room_id": str(message.room_id),
        "business_date": str(message.business_date),
    }
    if run.outcome == DAILY_RUN_APPENDED:
        _logger.info(
            "ac_shutdown_daily_appended",
            "当天的关机事件已补进当前批次",
            appended=run.appended,
            replaced=run.replaced,
            **common,
        )
        return
    _logger.warning(
        "ac_shutdown_daily_skipped",
        "这一天的关机事件没有补进去",
        reason=run.reason,
        **common,
    )
