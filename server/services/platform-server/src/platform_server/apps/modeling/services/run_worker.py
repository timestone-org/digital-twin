"""提供建模运行任务的后台消费与生命周期协调能力。"""

import asyncio
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from lib.errors import DependencyUnavailable
from lib.logging import (
    bind_log_context,
    get_logger,
    parse_traceparent,
    reset_log_context,
)
from lib.objectstore import ObjectStore
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.modeling.services import run_queue
from platform_server.apps.modeling.services.bdm_client import BdmConnection
from platform_server.apps.modeling.services.retention import (
    converge_pipeline,
)
from platform_server.apps.modeling.services.run_dispatch import (
    RUN_BUSY,
    RUN_DONE,
    RUN_INTERRUPTED,
    RUN_ORPHANED,
    DispatchOptions,
    execute_run,
)
from platform_server.apps.modeling.services.run_pool import (
    NodePool,
    PooledRunner,
)
from platform_server.apps.modeling.services.sessions import Sessions
from platform_server.apps.modeling.services.workflow_publication import (
    complete_training,
)

_logger = get_logger("platform.modeling.worker")

_MINUTE_S = 60  # 每分钟秒数


def _utc_now() -> datetime:
    """获取当前 UTC 时间。"""
    return datetime.now(UTC)


def business_offset_minutes(zone: ZoneInfo, moment: datetime) -> int:
    """计算指定时刻下业务时区相对 UTC 的分钟偏移。Args: zone, moment。"""
    offset = moment.astimezone(zone).utcoffset()
    return 0 if offset is None else int(offset.total_seconds() // _MINUTE_S)


@dataclass(frozen=True)
class RunConsumerOptions:
    """定义运行任务消费者的调度与依赖配置。"""

    target: StreamGroup
    prefetch: int
    block_ms: int
    claim_idle_ms: int
    node_timeout_s: float
    business_zone: ZoneInfo  # 业务时区
    keep_per_pipeline: int  # 每条流水线保留的明细运行数
    store: ObjectStore | None = None  # 二进制产物存储
    bdm_connection: BdmConnection | None = None
    hvac_reader: AcSourceReader | None = None
    stale_after_s: float = 3600
    clock: Callable[[], datetime] = _utc_now


class RunConsumer:
    """消费建模运行队列任务并协调执行、发布与产物收敛。"""

    def __init__(
        self,
        *,
        sessions: Sessions,
        stream: StreamLike,
        pool: NodePool,
        options: RunConsumerOptions,
    ) -> None:
        """初始化运行任务消费者。Args: sessions, stream, pool, options。"""
        self._sessions = sessions
        self._stream = stream
        self._pool = pool
        self._options = options
        self._is_stopping = False
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """通知消费者停止拉取新消息。"""
        self._is_stopping = True

    async def drain(self, timeout_s: float) -> None:
        """等待当前处理中的任务在时限内完成。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "modeling_worker_drain_timeout",
                "在途运行未能在宽限期内跑完，未确认的消息会被重新认领",
            )

    async def run(self) -> None:
        """启动消费者主循环直至收到停止信号。"""
        await self._stream.ensure_group(self._options.target)
        _logger.info(
            "modeling_worker_started",
            "建模运行消费者已就绪",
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
            _logger.warning(
                "modeling_worker_fetch_failed", "取消息失败", error=error
            )
            await asyncio.sleep(self._options.block_ms / 1000)
            return
        for entry in entries:
            if self._is_stopping:
                return
            try:
                await self._handle(entry)
            except Exception as error:
                _logger.warning(
                    "modeling_worker_message_failed",
                    "消息尚未完成，保留待确认状态",
                    entry_id=entry.entry_id,
                    error=error,
                )

    async def _fetch(self) -> list[StreamEntry]:
        """获取滞留或新增的待处理消息。"""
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
        """解码并处理单条队列消息，完成后确认消息。Args: entry。"""
        self._idle.clear()
        message = run_queue.decode(entry.fields)
        token = bind_log_context(
            trace_id=parse_traceparent(entry.fields.get("traceparent"))
        )
        try:
            if message is None:
                _logger.error(
                    "modeling_message_unreadable",
                    "读不懂的队列消息，直接确认丢弃",
                    entry_id=entry.entry_id,
                )
            elif not await self._process(message):
                return
            await self._stream.ack(self._options.target, entry.entry_id)
        finally:
            reset_log_context(token)
            self._idle.set()

    async def _process(self, message: run_queue.RunMessage) -> bool:
        """执行单次运行并返回消息是否可确认。Args: message。"""
        options = self._options
        try:
            report = await execute_run(
                self._sessions,
                run_id=message.run_id,
                options=DispatchOptions(
                    runner=PooledRunner(
                        self._pool, timeout_s=options.node_timeout_s
                    ),
                    tz_offset_minutes=business_offset_minutes(
                        options.business_zone, options.clock()
                    ),
                    business_timezone=options.business_zone.key,
                    store=options.store,
                    bdm_connection=options.bdm_connection,
                    hvac_reader=options.hvac_reader,
                    pool=self._pool,
                    stale_after_s=options.stale_after_s,
                ),
            )
        except Exception as error:
            _logger.error(
                "modeling_run_error",
                "运行编排抛出异常，消息保留待确认",
                run_id=str(message.run_id),
                error=error,
            )
            return False
        if report.outcome == RUN_BUSY:
            return False
        _log_report(message, report.outcome, report.status)
        await complete_training(
            self._sessions, message.run_id, options.store, pool=self._pool
        )
        await self._converge(report.pipeline_id)
        return True

    async def _converge(self, pipeline_id: uuid.UUID | None) -> None:
        """按保留策略清理流水线的历史运行明细与产物。Args: pipeline_id。"""
        if pipeline_id is None:
            return
        try:
            await converge_pipeline(
                self._sessions,
                pipeline_id=pipeline_id,
                keep=self._options.keep_per_pipeline,
                store=self._options.store,
            )
        except Exception as error:
            _logger.warning(
                "modeling_converge_failed",
                "老运行明细没收敛掉",
                pipeline_id=str(pipeline_id),
                error=error,
            )


def _log_report(
    message: run_queue.RunMessage, outcome: str, status: str
) -> None:
    """按运行结果类型记录结构化日志。Args: message, outcome, status。"""
    run_id = str(message.run_id)
    if outcome == RUN_DONE:
        _logger.info(
            "modeling_run_finished", "运行结束", run_id=run_id, status=status
        )
    elif outcome == RUN_INTERRUPTED:
        _logger.warning(
            "modeling_run_interrupted",
            "上一次执行中断，本次不重放",
            run_id=run_id,
        )
    elif outcome == RUN_ORPHANED:
        _logger.warning(
            "modeling_run_orphaned", "运行已不存在或已终态", run_id=run_id
        )
