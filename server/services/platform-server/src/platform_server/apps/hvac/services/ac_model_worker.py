"""训练任务消费服务：从消息流拉取、执行并确认模型训练任务。"""

import asyncio
from dataclasses import dataclass
from functools import partial

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import DependencyUnavailable
from lib.logging import (
    bind_log_context,
    get_logger,
    parse_traceparent,
    reset_log_context,
)
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_QUEUED,
    MODEL_STATUS_TRAINING,
)
from platform_server.apps.hvac.models import AcModel
from platform_server.apps.hvac.services import ac_dispatch, ac_model_queue
from platform_server.apps.hvac.services.ac_model_trainer import mark_failed
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)
from platform_server.apps.hvac.services.sessions import Sessions

_logger = get_logger("platform.hvac.ac_model_worker")


@dataclass(frozen=True)
class TrainerOptions:
    """消费循环的节奏参数。"""

    target: StreamGroup
    prefetch: int
    block_ms: int
    claim_idle_ms: int
    train_timeout_s: float
    timezone: str


class TrainingConsumer:
    """负责拉取、执行并确认训练任务消息的消费者。"""

    def __init__(
        self,
        *,
        database: Sessions,
        stream: StreamLike,
        options: TrainerOptions,
        workflow_trainer: WorkflowTrainer,
    ) -> None:
        """初始化训练消费者。

        Args: database, stream, options, workflow_trainer。
        """
        self._workflow_trainer = workflow_trainer
        self._database = database
        self._stream = stream
        self._options = options
        self._is_stopping = False
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """停止拉取新的训练任务消息。"""
        self._is_stopping = True

    async def drain(self, timeout_s: float) -> None:
        """在指定超时时间内等待当前在途任务完成。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "ac_model_worker_drain_timeout",
                "在途训练未能在宽限期内跑完，未确认的消息会被重新认领",
            )

    async def run(self) -> None:
        """启动训练任务的常驻消费循环。"""
        await self._stream.ensure_group(self._options.target)
        _logger.info(
            "ac_model_worker_started",
            "训练消费者已就绪",
            stream=self._options.target.stream,
            group=self._options.target.group,
        )
        while not self._is_stopping:
            await self._tick()

    async def _tick(self) -> None:
        """取一批消息并逐条处理；取不到就是一次空转。"""
        try:
            entries = await self._fetch()
        except DependencyUnavailable as error:
            _logger.warning(
                "ac_model_worker_fetch_failed", "取消息失败", error=error
            )
            await asyncio.sleep(self._options.block_ms / 1000)
            return
        for entry in entries:
            if self._is_stopping:
                return
            await self._handle(entry)

    async def _fetch(self) -> list[StreamEntry]:
        """优先获取滞留待确认消息，其次读取新消息。"""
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
        """处理一条消息：恢复链路 → 训练 → 确认。

        Args: entry。
        """
        self._idle.clear()
        message = ac_model_queue.decode(entry.fields)
        token = bind_log_context(
            trace_id=parse_traceparent(entry.fields.get("traceparent"))
        )
        try:
            if message is None:
                _logger.error(
                    "ac_model_message_unreadable",
                    "读不懂的队列消息，直接确认丢弃",
                    entry_id=entry.entry_id,
                )
            elif not await ac_dispatch.process_delivery(
                self._database,
                ac_dispatch.ConsumerDelivery(
                    message.dispatch_id,
                    entry.entry_id,
                    entry.fields,
                    ac_dispatch.TRAINING,
                    self._options.train_timeout_s,
                ),
                partial(_should_train, message),
                partial(self._process, message),
            ):
                return
            await self._stream.ack(self._options.target, entry.entry_id)
        finally:
            reset_log_context(token)
            self._idle.set()

    async def _process(self, message: ac_model_queue.TrainMessage) -> None:
        """执行单个训练任务并在超时或异常时记录失败状态。Args: message。"""
        try:
            async with asyncio.timeout(self._options.train_timeout_s):
                await self._workflow_trainer.train(
                    message, self._options.timezone
                )
        except TimeoutError:
            reason = f"训练超过 {self._options.train_timeout_s:.0f} 秒被掐断"
            await self._record_failure(message, reason=reason)
            return
        except Exception as error:
            _logger.error(
                "ac_model_train_error",
                "训练抛出异常",
                model_id=str(message.model_id),
                error=error,
            )
            await self._record_failure(message, reason=str(error))
            return
        _logger.info(
            "ac_workflow_training_completed",
            "工作流训练派发已处理",
            model_id=str(message.model_id),
        )

    async def _record_failure(
        self, message: ac_model_queue.TrainMessage, *, reason: str
    ) -> None:
        """记录训练任务的失败原因。Args: message, reason。"""
        try:
            await mark_failed(
                self._database,
                message.model_id,
                dispatch_id=message.dispatch_id,
                reason=reason,
            )
        except Exception as error:  # pragma: no cover - 依赖库同时不可用
            _logger.error(
                "ac_model_failure_unrecorded",
                "训练失败状态未能落库",
                error=error,
            )


async def _should_train(
    message: ac_model_queue.TrainMessage, session: AsyncSession
) -> bool:
    """确认消息仍属于当前待训任务。Args: message, session。"""
    model = await session.get(AcModel, message.model_id)
    return (
        model is not None
        and model.training_dispatch_id == message.dispatch_id
        and model.status in (MODEL_STATUS_QUEUED, MODEL_STATUS_TRAINING)
    )
