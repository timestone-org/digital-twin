"""关机抽取批次的生命周期：入队、分片结算、原子切换与人工排除。"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import commit_before_receipt
from lib.errors import Conflict
from lib.logging import current_traceparent, get_logger
from lib.stream import StreamGroup, StreamLike
from lib.utils.ids import uuid7
from lib.utils.timeutils import format_rfc3339
from platform_server.apps.hvac.crud import (
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    ac_shutdown_exclusion_crud,
    ac_shutdown_shard_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import (
    RoomNotFound,
    ShutdownRebuildInProgress,
    StartupSourceUnbound,
    TimeRangeInvalid,
)
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownExclusion,
    AcShutdownShard,
)
from platform_server.apps.hvac.schemas import (
    StartupExclusionIn,
    StartupRebuildIn,
    TimeWindow,
)
from platform_server.apps.hvac.services import ac_dispatch
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    SHUTDOWN_LOGIC_VERSION,
    ShutdownExtractionRules,
    restore_shutdown_configuration,
    shutdown_fingerprint,
    shutdown_snapshot_and_fingerprint,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_extract import (
    merge_extents,
)
from platform_server.apps.hvac.services.ac_startup_queue import (
    ShardMessage,
    publish_shards,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_service import (
    ResolvedWindow,
    ShardDispatch,
)
from platform_server.apps.hvac.services.ac_startup_shards import plan_months
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    BATCH_RETENTION,
    BATCH_STATUS_FAILED,
    BATCH_STATUS_READY,
    BATCH_STATUS_RUNNING,
    SHARD_STATUS_DONE,
    SHARD_STATUS_FAILED,
    SHARD_STATUS_SKIPPED,
)

_logger = get_logger("platform.hvac.ac_shutdown")
_MAX_REASON = 500


@dataclass(frozen=True)
class ShutdownRebuildPlan:
    """一次关机重算的入队计划；消息在事务提交后投递。"""

    batch: AcShutdownBatch
    messages: tuple[ShardMessage, ...]

    def dispatch(self) -> ShardDispatch:
        """摘出与 ORM 会话解耦的分片投递载荷。"""
        return ShardDispatch(batch_id=self.batch.id, messages=self.messages)


async def resolve_shutdown_window(
    sessions: Sessions,
    reader: AcSourceReader,
    *,
    room_id: uuid.UUID,
    asked: StartupRebuildIn,
) -> ResolvedWindow:
    """补齐并裁剪关机抽取时间窗；要求房间全部空调均绑定分钟数据源。

    Args: sessions, reader, room_id, asked。
    """
    async with sessions.session() as read:
        await _require_room(read, room_id)
        configuration = await load_configuration(
            read, room_id, timezone=reader.timezone, rules=ExtractionRules()
        )
    if (
        asked.window_start is not None
        and asked.window_end is not None
        and asked.window_start >= asked.window_end
    ):
        raise TimeRangeInvalid("区间左端必须早于右端")
    units = list(configuration.units)
    if not units or len(units) != len(configuration.members):
        raise StartupSourceUnbound(
            "关机抽取需要房间内全部空调均绑定分钟数据源，请先补齐数据源绑定"
        )
    extent = await merge_extents(reader, units)
    if extent is None:
        raise StartupSourceUnbound(
            "已绑定的分钟数据源没有历史记录，请先核对 EMS 中的分钟数据"
        )
    start = max(asked.window_start or extent.start, extent.start)
    end = min(asked.window_end or extent.end, extent.end)
    if start >= end:
        raise TimeRangeInvalid(
            "这一段里没有数据；数据范围是 "
            f"{format_rfc3339(extent.start)} 到 {format_rfc3339(extent.end)}"
        )
    trimmed_start = (
        asked.window_start is not None and asked.window_start < start
    )
    trimmed_end = asked.window_end is not None and asked.window_end > end
    return ResolvedWindow(
        window=TimeWindow(start=start, end=end),
        is_clamped=trimmed_start or trimmed_end,
        sources=frozenset(unit.source_object for unit in units),
    )


async def request_shutdown_rebuild(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    window: TimeWindow | ResolvedWindow,
    rules: ShutdownExtractionRules,
    timezone: str,
) -> ShutdownRebuildPlan:
    """建立新关机批次并登记分片，只入队不抽取。

    Args: session, room_id, window, rules, timezone。
    """
    await room_crud.require_and_lock(session, room_id)
    if await ac_shutdown_batch_crud.find_running(session, room_id) is not None:
        raise ShutdownRebuildInProgress(
            "这个房间已经有一次关机抽取在跑，请稍候"
        )
    configuration = await load_configuration(
        session, room_id, timezone=timezone, rules=ExtractionRules()
    )
    resolved = _checked_rebuild_window(configuration, window)
    months = plan_months(resolved.start, resolved.end)
    if not months:
        raise TimeRangeInvalid("抽取区间为空，无法切出任何分片")
    batch = _new_shutdown_batch(
        room_id, configuration, resolved, rules, len(months)
    )
    session.add(batch)
    await session.flush()
    await ac_shutdown_shard_crud.seed(session, batch.id, months)
    messages = _stage_shards(session, batch, months)
    await commit_before_receipt(session)
    _logger.info(
        "ac_shutdown_batch_requested",
        "关机抽取批次已入队",
        room_id=str(room_id),
        batch_id=str(batch.id),
        shard_total=len(months),
    )
    return ShutdownRebuildPlan(batch=batch, messages=messages)


def _checked_rebuild_window(
    configuration: RoomConfiguration, window: TimeWindow | ResolvedWindow
) -> TimeWindow:
    if len(configuration.units) != len(configuration.members) or not (
        configuration.units
    ):
        raise StartupSourceUnbound(
            "关机抽取需要房间内全部空调均绑定分钟数据源，请先补齐数据源绑定"
        )
    if isinstance(window, ResolvedWindow):
        if window.sources != frozenset(
            unit.source_object for unit in configuration.units
        ):
            raise Conflict(
                "读取数据范围期间房间的数据源绑定已变更，请重新选择范围"
            )
        return window.window
    return window


def _new_shutdown_batch(
    room_id: uuid.UUID,
    configuration: RoomConfiguration,
    window: TimeWindow,
    rules: ShutdownExtractionRules,
    shards: int,
) -> AcShutdownBatch:
    """构造初始运行中的关机抽取批次实体。

    Args: room_id, configuration, window, rules, shards。
    """
    snapshot, fingerprint = shutdown_snapshot_and_fingerprint(
        configuration, rules
    )
    return AcShutdownBatch(
        room_id=room_id,
        params_fingerprint=fingerprint,
        configuration_snapshot=snapshot,
        logic_version=SHUTDOWN_LOGIC_VERSION,
        window_start=window.start,
        window_end=window.end,
        status=BATCH_STATUS_RUNNING,
        is_current=False,
        shard_total=shards,
        shard_done=0,
    )


def _stage_shards(
    session: AsyncSession, batch: AcShutdownBatch, months: list[str]
) -> tuple[ShardMessage, ...]:
    traceparent = current_traceparent()
    messages: list[ShardMessage] = []
    for month in months:
        dispatch_id = uuid7()
        message = ShardMessage(
            batch.id, batch.room_id, month, traceparent, dispatch_id
        )
        ac_dispatch.stage_dispatch(
            session,
            dispatch_id,
            ac_dispatch.SHUTDOWN_SHARD,
            message.to_fields(),
        )
        messages.append(message)
    return tuple(messages)


async def finalize_shutdown_if_complete(
    session: AsyncSession, batch_id: uuid.UUID
) -> AcShutdownBatch | None:
    """全部分片完成后校验配置并原子切换为房间当前关机批次。

    Args: session, batch_id。
    """
    batch = await ac_shutdown_batch_crud.lock(session, batch_id)
    if batch is None or batch.status != BATCH_STATUS_RUNNING:
        return None
    counts = await ac_shutdown_shard_crud.count_by_status(session, batch_id)
    batch.shard_done = counts.get(SHARD_STATUS_DONE, 0)
    episodes = await ac_shutdown_episode_crud.count_by_outcome(
        session, batch.id
    )
    batch.episode_count = sum(episodes.values())
    if counts.get(SHARD_STATUS_FAILED, 0):
        return await _fail(session, batch)
    if not (
        batch.shard_done == batch.shard_total
        and sum(counts.values()) == batch.shard_total
    ):
        return None
    if not await _configuration_current(session, batch):
        return await _fail_stale(session, batch)
    return await _publish(session, batch)


async def _fail(
    session: AsyncSession, batch: AcShutdownBatch
) -> AcShutdownBatch:
    batch.status = BATCH_STATUS_FAILED
    await session.flush()
    _logger.error(
        "ac_shutdown_batch_failed",
        "关机抽取批次有分片失败，当前批次保持不变",
        room_id=str(batch.room_id),
        batch_id=str(batch.id),
    )
    return batch


async def _fail_stale(
    session: AsyncSession, batch: AcShutdownBatch
) -> AcShutdownBatch:
    batch.status = BATCH_STATUS_FAILED
    await session.flush()
    _logger.warning(
        "ac_shutdown_batch_config_changed",
        "关机抽取期间房间配置已变化，批次作废，当前批次保持不变",
        room_id=str(batch.room_id),
        batch_id=str(batch.id),
    )
    return batch


async def _publish(
    session: AsyncSession, batch: AcShutdownBatch
) -> AcShutdownBatch:
    batch.unmatched_exclusion_count = (
        await ac_shutdown_exclusion_crud.count_unmatched(
            session, room_id=batch.room_id, batch_id=batch.id
        )
    )
    batch.status = BATCH_STATUS_READY
    await ac_shutdown_batch_crud.promote_current(session, batch)
    pruned = await ac_shutdown_batch_crud.prune(
        session, batch.room_id, keep=BATCH_RETENTION
    )
    _logger.info(
        "ac_shutdown_batch_ready",
        "关机抽取批次已切换为当前批次",
        room_id=str(batch.room_id),
        batch_id=str(batch.id),
        episode_count=batch.episode_count,
        unmatched_exclusions=batch.unmatched_exclusion_count,
        pruned=len(pruned),
    )
    return batch


async def fail_shutdown_shard(
    session: AsyncSession, message: ShardMessage, *, reason: str
) -> None:
    """将关机分片记为失败，批次后续在收尾时止步失败。

    Args: session, message, reason。
    """
    batch = await ac_shutdown_batch_crud.lock(session, message.batch_id)
    if batch is None:
        return
    if batch.status != BATCH_STATUS_RUNNING:
        await ac_shutdown_shard_crud.settle_pending(
            session,
            AcShutdownShard(batch_id=batch.id, month=message.month),
            status=SHARD_STATUS_SKIPPED,
            error="批次已停止抽取",
        )
        return
    text = reason.strip()[:_MAX_REASON] or "未说明原因"
    settled = await ac_shutdown_shard_crud.settle_pending(
        session,
        AcShutdownShard(batch_id=message.batch_id, month=message.month),
        status=SHARD_STATUS_FAILED,
        error=text,
    )
    if settled:
        _logger.error(
            "ac_shutdown_shard_failed",
            "关机分片抽取失败",
            batch_id=str(message.batch_id),
            month=message.month,
            reason=text,
        )


async def dispatch_shutdown_shards(
    stream: StreamLike,
    database: Sessions,
    *,
    target: StreamGroup,
    plan: ShardDispatch,
) -> None:
    """事务提交后将关机分片任务投进队列。

    Args: stream, database, target, plan。
    """
    dispatch_ids = tuple(
        message.dispatch_id
        for message in plan.messages
        if message.dispatch_id is not None
    )
    if len(dispatch_ids) == len(plan.messages):
        await ac_dispatch.publish_waiting(
            database,
            stream,
            {ac_dispatch.SHUTDOWN_SHARD: target.stream},
            dispatch_ids,
        )
        return
    try:
        await publish_shards(
            stream, target=target, messages=list(plan.messages)
        )
    except Exception as error:
        _logger.error(
            "ac_shutdown_dispatch_failed",
            "关机分片任务未能入队，批次判失败",
            batch_id=str(plan.batch_id),
            error=error,
        )
        await _open_and_fail(database, plan.batch_id)


async def _open_and_fail(database: Sessions, batch_id: uuid.UUID) -> None:
    try:
        async with database.session() as session:
            batch = await ac_shutdown_batch_crud.lock(session, batch_id)
            if batch is not None and batch.status == BATCH_STATUS_RUNNING:
                await _fail(session, batch)
    except Exception as error:  # pragma: no cover - 依赖库同时不可用
        _logger.error(
            "ac_shutdown_batch_failure_unrecorded",
            "关机批次失败状态未能落库",
            batch_id=str(batch_id),
            error=error,
        )


async def put_shutdown_exclusion(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    started_at: datetime,
    payload: StartupExclusionIn,
    excluded_by: str,
) -> AcShutdownExclusion:
    """按自然键写入关机人工排除，重复调用覆盖。

    Args: session, room_id, started_at, payload, excluded_by。
    """
    await _require_room(session, room_id)
    await ac_shutdown_exclusion_crud.upsert(
        session,
        AcShutdownExclusion(
            room_id=room_id,
            started_at=started_at,
            reason=payload.reason,
            excluded_by=excluded_by,
        ),
    )
    await session.flush()
    _logger.info(
        "ac_shutdown_exclusion_set",
        "关机事件已人工排除",
        room_id=str(room_id),
        started_at=started_at.isoformat(),
    )
    found = await ac_shutdown_exclusion_crud.find(
        session, room_id=room_id, started_at=started_at
    )
    if found is None:  # pragma: no cover - 刚写完必然取得到
        raise RoomNotFound("关机人工排除写入后未能取回")
    return found


async def delete_shutdown_exclusion(
    session: AsyncSession, *, room_id: uuid.UUID, started_at: datetime
) -> None:
    """幂等取消一条关机人工排除。Args: session, room_id, started_at。"""
    await _require_room(session, room_id)
    removed = await ac_shutdown_exclusion_crud.delete_by_key(
        session, room_id, started_at
    )
    if removed:
        _logger.info(
            "ac_shutdown_exclusion_cleared",
            "关机人工排除已取消",
            room_id=str(room_id),
            started_at=started_at.isoformat(),
        )


async def _require_room(session: AsyncSession, room_id: uuid.UUID) -> None:
    if await room_crud.get(session, room_id) is None:
        raise RoomNotFound("房间不存在")


async def _configuration_current(
    session: AsyncSession, batch: AcShutdownBatch
) -> bool:
    if batch.configuration_snapshot is None:
        return False
    saved, rules = restore_shutdown_configuration(batch.configuration_snapshot)
    current = await load_configuration(
        session,
        batch.room_id,
        timezone=saved.timezone,
        rules=ExtractionRules(),
        should_lock_units=True,
    )
    return shutdown_fingerprint(current, rules) == batch.params_fingerprint
