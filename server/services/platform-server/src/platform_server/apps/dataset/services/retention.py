"""提供台账数据保留期清理的周期调度、执行锚点与租约协调服务。"""

import asyncio
import contextlib
from contextvars import Token
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Protocol

from lib.logging import (
    LogContext,
    bind_log_context,
    get_logger,
    reset_log_context,
)
from lib.utils.ids import uuid7
from lib.utils.timeutils import format_rfc3339, to_utc, utcnow
from platform_server.apps.dataset.services.collector import number_or
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.retention_run import (
    Budget,
    RetentionJob,
    RetentionStats,
    load_jobs,
    reindex_span,
    sweep_table,
)
from platform_server.apps.dataset.services.sessions import (
    Sessions,
    relational_sessions_of,
)
from platform_server.apps.runtime_params.services import (
    SECTION_DATASET,
    param_service,
)
from platform_server.lease import Lease
from platform_server.settings import Settings

_logger = get_logger("platform.dataset.retention")

ANCHOR_KEY = "platform:dataset:retention:anchor"  # 清理执行锚点键
ANCHOR_TTL_S = 30 * 86_400  # 清理执行锚点过期时间（秒）
_TRACE_ID_LENGTH = 32  # 链路追踪标识十六进制长度
_SPAN_ID_LENGTH = 16  # 跨度标识十六进制长度


class AnchorStore(Protocol):
    """清理执行锚点的键值存储协议。"""

    async def get_json(self, key: str) -> Any | None:
        """读取指定键对应的 JSON 值。

        Args: key。
        """
        ...

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """写入指定键的 JSON 值并设置过期时长。

        Args: key, value, ttl_s。
        """
        ...

    async def delete(self, key: str) -> None:
        """删除指定键。

        Args: key。
        """
        ...


@dataclass(frozen=True)
class RetentionAnchor:
    """台账保留期清理执行锚点的读写接口。"""

    store: AnchorStore
    key: str = ANCHOR_KEY

    async def read(self) -> datetime | None:
        """读取上次清理执行时刻，未记录或不可读时返回空。"""
        try:
            raw = await self.store.get_json(self.key)
        except Exception as error:
            _logger.warning(
                "dataset_retention_anchor_unreadable",
                "读不到执行锚点，本趟按尚未锚定处理",
                error_type=type(error).__name__,
            )
            return None
        return _moment_of(raw)

    async def write(self, moment: datetime) -> None:
        """更新清理执行锚点时间。

        Args: moment。
        """
        try:
            await self.store.set_json(
                self.key, format_rfc3339(moment), ttl_s=ANCHOR_TTL_S
            )
        except Exception as error:
            _logger.warning(
                "dataset_retention_anchor_unwritable",
                "执行锚点没写下去，下一趟会重新锚定",
                error_type=type(error).__name__,
            )

    async def clear(self) -> None:
        """清除清理执行锚点以便重新开始计时。"""
        with contextlib.suppress(Exception):
            await self.store.delete(self.key)


@dataclass(frozen=True)
class RetentionContext:
    """保留期清理循环所需的依赖集合。"""

    database: Sessions
    anchor: RetentionAnchor
    dirty: DatasetDirtyLog
    settings: Settings


@dataclass(frozen=True)
class RetentionKnobs:
    """单次保留期清理的有效运行参数快照。"""

    is_enabled: bool
    interval_s: float
    max_rows_per_run: int
    table_timeout_s: float


@dataclass(frozen=True)
class _Sweep:
    """单次清理周期的执行上下文与产出统计。"""

    now: datetime
    budget: Budget
    stats: RetentionStats
    table_timeout_s: float


class DatasetRetention:
    """台账数据保留期定期清理服务。"""

    def __init__(self, *, context: RetentionContext, lease: Lease) -> None:
        """初始化保留期清理服务。

        Args: context, lease。
        """
        self._context = context
        self._lease = lease
        self._stopped = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._is_leader = False
        self._interval_s = context.settings.dataset_retention_interval_s

    @property
    def is_leader(self) -> bool:
        """返回当前实例是否持有清理执行租约。"""
        return self._is_leader

    async def run(self) -> None:
        """持续按周期触发清理直至收到停止信号。"""
        while not self._stopped.is_set():
            self._idle.clear()
            try:
                await self.tick()
            except Exception as error:
                _logger.error(
                    "dataset_retention_tick_failed",
                    "保留期清理这一趟出错，下一趟继续",
                    error_type=type(error).__name__,
                )
            finally:
                self._idle.set()
            await self._pause(self._interval_s)

    async def tick(self) -> None:
        """执行单次保留期清理检查与清理流程。"""
        token = _bind_tick_trace()
        try:
            if not await self._hold_lease():
                return
            knobs = await self._read_knobs()
            self._interval_s = knobs.interval_s
            now = utcnow()
            if not await self._is_due(knobs, now):
                return
            stats = await self._sweep_all(knobs, now)
            await self._context.anchor.write(now)
            _log_run(stats)
        finally:
            reset_log_context(token)

    def stop(self) -> None:
        """发出停止信号，不再开启新的清理周期。"""
        self._stopped.set()

    async def drain(self, timeout_s: float) -> None:
        """等待当前正在执行的清理周期在超时内结束。

        Args: timeout_s。
        """
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._idle.wait(), timeout=timeout_s)

    async def release(self) -> None:
        """释放当前持有的清理执行租约。"""
        if not self._is_leader:
            return
        self._is_leader = False
        await self._lease.release()
        _logger.info("dataset_retention_lease_released", "已让出台账清理租约")

    async def _read_knobs(self) -> RetentionKnobs:
        """读取本周期有效的保留期清理运行参数。"""
        async with relational_sessions_of(
            self._context.database
        ).session() as session:
            values = await param_service.effective_values(
                session,
                settings=self._context.settings,
                section=SECTION_DATASET,
            )
        return knobs_of(values, self._context.settings)

    async def _is_due(self, knobs: RetentionKnobs, now: datetime) -> bool:
        """判断当前周期是否满足执行清理的条件。

        Args: knobs, now。
        """
        anchor = self._context.anchor
        if not knobs.is_enabled:
            await anchor.clear()
            return False
        period = timedelta(seconds=knobs.interval_s)
        last_run = await anchor.read()
        if last_run is None:
            await anchor.write(now)
            _logger.info(
                "dataset_retention_anchored",
                "保留期清理已锚定，等满一个完整周期之后才第一次删",
                due_at=format_rfc3339(now + period),
            )
            return False
        return now - last_run >= period

    async def _sweep_all(
        self, knobs: RetentionKnobs, now: datetime
    ) -> RetentionStats:
        """遍历配置了保留期的台账执行清理并回收索引。

        Args: knobs, now。
        """
        jobs = await load_jobs(self._context.database)
        sweep = _Sweep(
            now=now,
            budget=Budget(knobs.max_rows_per_run),
            stats=RetentionStats(),
            table_timeout_s=knobs.table_timeout_s,
        )
        for job in jobs:
            if self._stopped.is_set() or sweep.budget.is_exhausted:
                break
            sweep.stats.tables += 1
            await self._sweep_one(job, sweep)
            await asyncio.sleep(0)
        sweep.stats.is_capped = sweep.budget.is_exhausted
        await self._reindex(sweep.stats)
        return sweep.stats

    async def _sweep_one(self, job: RetentionJob, sweep: _Sweep) -> None:
        """执行单张台账的过期数据清理并记录统计与脏标记。

        Args: job, sweep。
        """
        try:
            async with asyncio.timeout(sweep.table_timeout_s):
                result = await sweep_table(
                    self._context.database,
                    job,
                    now=sweep.now,
                    budget=sweep.budget,
                )
        except Exception as error:
            sweep.stats.failed += 1
            _logger.error(
                "dataset_retention_table_failed",
                "这张台账这一趟没删完，下一趟继续",
                table_code=job.code,
                error_type=type(error).__name__,
            )
            return
        sweep.stats.absorb(job, result)
        if result.rows:
            await self._context.dirty.mark(job.code)

    async def _reindex(self, stats: RetentionStats) -> None:
        """对本周期发生删除的时间跨度执行索引回收。

        Args: stats。
        """
        span = stats.span()
        if span is None:
            return
        stats.reindexed = await reindex_span(self._context.database, span=span)

    async def _hold_lease(self) -> bool:
        """获取或续期清理执行租约，返回当前是否持有租约。"""
        if self._is_leader:
            if await self._lease.renew():
                return True
            self._is_leader = False
            _logger.error(
                "dataset_retention_lease_lost", "租约续期失败，立刻停止清理"
            )
            return False
        is_acquired = await self._lease.acquire()
        if is_acquired:
            _logger.info(
                "dataset_retention_lease_acquired",
                "接管台账保留期清理，本副本成为 leader",
            )
        self._is_leader = is_acquired
        return is_acquired

    async def _pause(self, delay_s: float) -> None:
        """休眠至下一执行周期或收到停止信号。

        Args: delay_s。
        """
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._stopped.wait(), timeout=delay_s)


def knobs_of(
    values: dict[str, bool | int | float], settings: Settings
) -> RetentionKnobs:
    """将运行参数字典转换为保留期清理参数快照。

    Args: values, settings。
    """
    return RetentionKnobs(
        is_enabled=bool(
            values.get(
                "dataset_retention_enabled",
                settings.dataset_retention_enabled,
            )
        ),
        interval_s=number_or(
            values.get("dataset_retention_interval_s"),
            settings.dataset_retention_interval_s,
        ),
        max_rows_per_run=int(
            number_or(
                values.get("dataset_retention_max_rows_per_run"),
                settings.dataset_retention_max_rows_per_run,
            )
        ),
        table_timeout_s=number_or(
            values.get("dataset_retention_table_timeout_s"),
            settings.dataset_retention_table_timeout_s,
        ),
    )


def _moment_of(raw: Any) -> datetime | None:
    """将锚点原始值解析为 UTC 时间戳。

    Args: raw。
    """
    if not isinstance(raw, str):
        return None
    try:
        moment = datetime.fromisoformat(raw)
    except ValueError:
        _logger.warning(
            "dataset_retention_anchor_unreadable",
            "执行锚点不是合法时刻，本趟按尚未锚定处理",
        )
        return None
    return to_utc(moment)


def _log_run(stats: RetentionStats) -> None:
    """记录单次保留期清理的执行统计日志。

    Args: stats。
    """
    if stats.is_capped:
        _logger.warning(
            "dataset_retention_capped",
            "本趟达到单趟实删行数上限，剩下的过期行留到下一趟",
            rows=stats.rows,
            tables=stats.tables,
        )
    if not stats.rows and not stats.failed:
        return
    _logger.info(
        "dataset_retention_run",
        "保留期清理跑完一趟",
        tables=stats.tables,
        rows=stats.rows,
        failed=stats.failed,
        reindexed=stats.reindexed,
        swept=sorted(stats.swept),
    )


def _bind_tick_trace() -> Token[LogContext]:
    """为单次清理周期绑定新的链路追踪上下文。"""
    return bind_log_context(
        trace_id=uuid7().hex[:_TRACE_ID_LENGTH],
        span_id=uuid7().hex[:_SPAN_ID_LENGTH],
        route="dataset_retention.tick",
    )
