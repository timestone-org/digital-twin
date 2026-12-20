"""提供台账周期聚合采集的常驻调度循环与运行参数解析能力。"""

import asyncio
import contextlib
import uuid
from collections.abc import Sequence
from contextvars import Token
from dataclasses import dataclass
from datetime import datetime

from lib.logging import (
    LogContext,
    bind_log_context,
    get_logger,
    reset_log_context,
)
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from platform_server.apps.dataset.crud import table_crud
from platform_server.apps.dataset.services.aggregate import HistoryReader
from platform_server.apps.dataset.services.collect_run import (
    RunContext,
    RunLimits,
    RunOutcome,
    collect_table,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.sessions import Sessions
from platform_server.apps.runtime_params.services import (
    SECTION_DATASET,
    param_service,
)
from platform_server.lease import Lease
from platform_server.settings import Settings

_logger = get_logger("platform.dataset.collector")

_TRACE_ID_LENGTH = 32  # 链路追踪标识十六进制长度
_SPAN_ID_LENGTH = 16  # 跨度标识十六进制长度


@dataclass(frozen=True)
class CollectorContext:
    """封装采集调度循环所需的协作依赖与配置。"""

    database: Sessions
    history: HistoryReader
    dirty: DatasetDirtyLog
    settings: Settings


@dataclass(frozen=True)
class CollectorKnobs:
    """表示单轮采集使用的有效运行参数快照。"""

    is_enabled: bool
    interval_s: float
    table_timeout_s: float
    limits: RunLimits


class DatasetCollector:
    """协调租约竞争、参数读取与全部聚合台账的周期采集。"""

    def __init__(self, *, context: CollectorContext, lease: Lease) -> None:
        """初始化采集器实例及其依赖项。

        Args: context, lease。
        """
        self._context = context
        self._lease = lease
        self._stopped = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._is_leader = False
        self._interval_s = context.settings.dataset_interval_s

    @property
    def is_leader(self) -> bool:
        """判断当前实例是否持有采集租约。"""
        return self._is_leader

    async def run(self) -> None:
        """持续执行采集调度循环直至收到停止信号。"""
        while not self._stopped.is_set():
            self._idle.clear()
            try:
                await self.tick()
            except Exception as error:
                _logger.error(
                    "dataset_collect_tick_failed",
                    "台账采集这一拍出错，下一拍继续",
                    error_type=type(error).__name__,
                )
            finally:
                self._idle.set()
            await self._pause(self._interval_s)

    async def tick(self) -> None:
        """执行单轮租约维护、参数读取与全量台账采集。"""
        token = _bind_tick_trace()
        try:
            if not await self._hold_lease():
                return
            knobs = await self._read_knobs()
            self._interval_s = knobs.interval_s
            if not knobs.is_enabled:
                return
            await self._collect_all(knobs)
        finally:
            reset_log_context(token)

    def stop(self) -> None:
        """向采集循环发出停止信号。"""
        self._stopped.set()

    async def drain(self, timeout_s: float) -> None:
        """在指定超时时间内等待当前采集轮次完成。

        Args: timeout_s。
        """
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._idle.wait(), timeout=timeout_s)

    async def release(self) -> None:
        """在持有租约时主动释放并清除领导者标记。"""
        if not self._is_leader:
            return
        self._is_leader = False
        await self._lease.release()
        _logger.info("dataset_collect_lease_released", "已让出台账采集租约")

    async def _read_knobs(self) -> CollectorKnobs:
        """读取当前生效的台账采集运行参数。"""
        async with self._context.database.session() as session:
            values = await param_service.effective_values(
                session,
                settings=self._context.settings,
                section=SECTION_DATASET,
            )
        return knobs_of(values, self._context.settings)

    async def _collect_all(self, knobs: CollectorKnobs) -> None:
        """遍历全部按周期聚合的台账并依次执行单表采集。

        Args: knobs。
        """
        async with self._context.database.session() as session:
            table_ids = await table_crud.aggregating_ids(session)
        now = utcnow()
        outcomes: list[RunOutcome] = []
        for table_id in table_ids:
            if self._stopped.is_set():
                break
            outcome = await self._collect_one(table_id, knobs, now)
            if outcome is not None:
                outcomes.append(outcome)
            if not await self._hold_lease():
                break
            await asyncio.sleep(0)
        _log_tick(outcomes)

    async def _collect_one(
        self, table_id: uuid.UUID, knobs: CollectorKnobs, now: datetime
    ) -> RunOutcome | None:
        """在独立超时保护下采集单张台账。

        Args: table_id, knobs, now。
        """
        try:
            async with asyncio.timeout(knobs.table_timeout_s):
                return await collect_table(
                    self._context.database,
                    self._run_context(),
                    table_id=table_id,
                    now=now,
                    limits=knobs.limits,
                )
        except Exception as error:
            _logger.error(
                "dataset_collect_table_failed",
                "这张台账这一拍没算完，下一拍继续",
                table_id=str(table_id),
                error_type=type(error).__name__,
            )
            return None

    def _run_context(self) -> RunContext:
        """构建单表采集所需的上下文与时区配置。"""
        return RunContext(
            history=self._context.history,
            dirty=self._context.dirty,
            timezone=self._context.settings.dataset_bucket_timezone,
        )

    async def _hold_lease(self) -> bool:
        """续期或尝试获取采集租约并返回当前持有状态。"""
        if self._is_leader and await self._lease.renew():
            return True
        was_leader = self._is_leader
        is_acquired = await self._lease.acquire()
        self._is_leader = is_acquired
        if is_acquired and not was_leader:
            _logger.info(
                "dataset_collect_lease_acquired",
                "接管台账采集，本副本成为 leader",
            )
        if was_leader and not is_acquired:
            _logger.warning(
                "dataset_collect_lease_lost", "租约续期失败，立刻停止采集"
            )
        return is_acquired

    async def _pause(self, delay_s: float) -> None:
        """等待下一轮调度并在收到停止信号时提前唤醒。

        Args: delay_s。
        """
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._stopped.wait(), timeout=delay_s)


def knobs_of(
    values: dict[str, bool | int | float], settings: Settings
) -> CollectorKnobs:
    """将运行参数字典与默认配置汇总为采集参数快照。

    Args: values, settings。
    """
    return CollectorKnobs(
        is_enabled=bool(
            values.get("dataset_enabled", settings.dataset_enabled)
        ),
        interval_s=number_or(
            values.get("dataset_interval_s"), settings.dataset_interval_s
        ),
        table_timeout_s=number_or(
            values.get("dataset_table_timeout_s"),
            settings.dataset_table_timeout_s,
        ),
        limits=RunLimits(
            recompute_tail_buckets=int(
                number_or(
                    values.get("dataset_recompute_tail_buckets"),
                    settings.dataset_recompute_tail_buckets,
                )
            ),
            max_buckets_per_tick=int(
                number_or(
                    values.get("dataset_max_buckets_per_tick"),
                    settings.dataset_max_buckets_per_tick,
                )
            ),
        ),
    )


def number_or(raw: object, fallback: float) -> float:
    """将参数值收窄为非布尔数值或返回回落值。

    Args: raw, fallback。
    """
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return fallback
    return raw


def _log_tick(outcomes: Sequence[RunOutcome]) -> None:
    """在产生写入或待配置列时记录本轮采集汇总日志。

    Args: outcomes。
    """
    rows = sum(outcome.written for outcome in outcomes)
    awaiting = [
        outcome.table_code
        for outcome in outcomes
        if outcome.is_awaiting_columns
    ]
    if not rows and not awaiting:
        return
    _logger.info(
        "dataset_collect_tick",
        "台账采集这一拍算完了",
        tables=len(outcomes),
        rows=rows,
        awaiting_columns=sorted(awaiting),
    )


def _bind_tick_trace() -> Token[LogContext]:
    """为当前采集轮次绑定新的链路追踪上下文。"""
    return bind_log_context(
        trace_id=uuid7().hex[:_TRACE_ID_LENGTH],
        span_id=uuid7().hex[:_SPAN_ID_LENGTH],
        route="dataset_collect.tick",
    )
