"""提供暖通后台任务的持久投递调度与幂等消费协调能力。"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.stream import StreamLike
from lib.utils.ids import uuid7
from platform_server.apps.hvac.crud import ac_dispatch
from platform_server.apps.hvac.models import AcDispatch
from platform_server.apps.hvac.services.sessions import Sessions

TRAINING = "training"  # 训练任务类型
SHARD = "shard"  # 开机分片抽取任务类型
SHUTDOWN_SHARD = "shutdown_shard"  # 关机分片抽取任务类型
PUBLISH_LEASE_S = 30  # 投递认领租约时长（秒）
PUBLISH_BUDGET_S = 5  # 单条投递超时预算（秒）
POLL_INTERVAL_S = 5  # 轮询间隔（秒）
POLL_BUDGET_S = 20  # 单轮投递超时预算（秒）
POLL_LIMIT = 20  # 单轮最大投递条数
EXECUTION_GRACE_S = 30  # 执行租约宽限时长（秒）

_logger = get_logger("platform.hvac.dispatch")


def stage_dispatch(
    session: AsyncSession,
    dispatch_id: uuid.UUID,
    kind: str,
    fields: dict[str, str],
) -> None:
    """暂存待投递的暖通任务消息。Args: session, dispatch_id, kind, fields。"""
    session.add(AcDispatch(id=dispatch_id, kind=kind, fields=fields))


async def _publish_one(
    database: Sessions,
    stream: StreamLike,
    targets: Mapping[str, str],
    requested: tuple[uuid.UUID, ...] | None,
) -> bool:
    """认领并发布单条待投递任务。

    Args: database, stream, targets, requested。
    """
    async with asyncio.timeout(PUBLISH_BUDGET_S):
        async with database.session() as session:
            attempt = await ac_dispatch.claim_dispatch(
                session, targets.keys(), requested, PUBLISH_LEASE_S
            )
        if attempt is None:
            return False
        async with database.session() as session:
            if not await ac_dispatch.is_current(session, attempt):
                return False
        if not attempt.fields.get("traceparent"):
            raise ValueError("HVAC 投递信封缺少 traceparent")
        await stream.publish(targets[attempt.kind], attempt.fields)
        async with database.session() as session:
            await ac_dispatch.mark_published(session, attempt)
        return True


async def publish_waiting(
    database: Sessions,
    stream: StreamLike,
    targets: Mapping[str, str],
    requested: tuple[uuid.UUID, ...] | None = None,
    should_stop: Callable[[], bool] = lambda: False,
) -> int:
    """批量发布待投递任务并返回成功数。

    Args: database, stream, targets, requested, should_stop。
    """
    count = 0
    try:
        async with asyncio.timeout(POLL_BUDGET_S):
            for _ in range(POLL_LIMIT):
                if should_stop():
                    break
                if not await _publish_one(database, stream, targets, requested):
                    break
                count += 1
    except Exception as error:
        _logger.warning(
            "ac_dispatch_pending", "任务仍待投递，将在租约期后接力", error=error
        )
    return count


class AcDispatchWorker:
    """定期投递已暂存暖通任务的后台调度器。"""

    def __init__(
        self, database: Sessions, stream: StreamLike, targets: Mapping[str, str]
    ) -> None:
        """初始化任务投递调度器。Args: database, stream, targets。"""
        self.database = database
        self.stream = stream
        self.targets = targets
        self._stop = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()

    async def run(self) -> None:
        """周期性投递待处理任务并清理已完成记录。"""
        while not self._stop.is_set():
            self._idle.clear()
            try:
                await publish_waiting(
                    self.database,
                    self.stream,
                    self.targets,
                    should_stop=self._stop.is_set,
                )
                await self._prune()
            finally:
                self._idle.set()
            try:
                async with asyncio.timeout(POLL_INTERVAL_S):
                    await self._stop.wait()
            except TimeoutError:
                continue

    async def _prune(self) -> None:
        """清理已完成的任务投递记录。"""
        try:
            async with (
                asyncio.timeout(PUBLISH_BUDGET_S),
                self.database.session() as session,
            ):
                await ac_dispatch.prune_completed(session)
        except Exception as error:
            _logger.warning(
                "ac_dispatch_prune_failed", "暂未清理已处理的任务", error=error
            )

    def stop(self) -> None:
        """停止领取新的投递周期。"""
        self._stop.set()

    async def drain(self, timeout_s: float) -> None:
        """等待当前投递批次完成。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "ac_dispatch_drain_timeout", "任务投递将在租约期后接力"
            )


@dataclass(frozen=True)
class ConsumerDelivery:
    """队列条目及其关联的持久任务身份信息。"""

    dispatch_id: uuid.UUID | None
    entry_id: str
    fields: Mapping[str, str]
    kind: str
    timeout_s: float


async def process_delivery(
    database: Sessions,
    delivery: ConsumerDelivery,
    can_run: Callable[[AsyncSession], Awaitable[bool]],
    action: Callable[[], Awaitable[bool | None]],
) -> bool:
    """协调单条任务消息的幂等执行并返回是否允许确认。

    Args: database, delivery, can_run, action。
    """
    if delivery.dispatch_id is None:
        return (await action()) is not False
    async with database.session() as session:
        token, should_ack = await _claim_execution(
            session, delivery.dispatch_id, delivery, can_run
        )
    if token is None:
        return should_ack
    if (await action()) is False:
        await _release_execution_best_effort(
            database, delivery.dispatch_id, token
        )
        return False
    async with database.session() as session:
        return await ac_dispatch.complete(session, delivery.dispatch_id, token)


async def _release_execution_best_effort(
    database: Sessions, dispatch_id: uuid.UUID, token: uuid.UUID
) -> None:
    """尽力释放未完成任务的执行租约，异常时记录日志并依赖租约超时回退。

    Args: database, dispatch_id, token。
    """
    try:
        async with database.session() as session:
            await ac_dispatch.release_execution(session, dispatch_id, token)
    except Exception as error:
        _logger.warning(
            "ac_dispatch_execution_release_failed",
            "释放未完成任务的执行租约失败，将在租约到期后重放",
            dispatch_id=str(dispatch_id),
            error=error,
        )


async def _claim_execution(
    session: AsyncSession,
    dispatch_id: uuid.UUID,
    delivery: ConsumerDelivery,
    can_run: Callable[[AsyncSession], Awaitable[bool]],
) -> tuple[uuid.UUID | None, bool]:
    """校验并认领指定任务的执行资格。

    Args: session, dispatch_id, delivery, can_run。
    """
    row = await ac_dispatch.lock_dispatch(session, dispatch_id)
    if row is None or row.completed_at is not None:
        return None, True
    if row.kind != delivery.kind or row.fields != delivery.fields:
        return None, True
    if row.entry_id is not None and row.entry_id != delivery.entry_id:
        return None, True
    now = await ac_dispatch.database_now(session)
    if row.execution_until is not None and row.execution_until > now:
        return None, False
    if not await can_run(session):
        row.completed_at = now
        return None, True
    token = uuid7()
    row.entry_id = delivery.entry_id
    row.execution_token = token
    row.execution_until = now + timedelta(
        seconds=delivery.timeout_s + EXECUTION_GRACE_S
    )
    return token, False
