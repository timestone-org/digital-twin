"""开机事件抽取批次生命周期服务，负责重算入队、收尾切换与人工排除管理。

运行时口径见 docs/AC_STARTUP_DESIGN.md §5。
"""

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
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_exclusion_crud,
    ac_startup_shard_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import (
    RoomNotFound,
    StartupRebuildInProgress,
    StartupSourceUnbound,
    TimeRangeInvalid,
)
from platform_server.apps.hvac.models import (
    AcStartupBatch,
    AcStartupExclusion,
    AcStartupShard,
)
from platform_server.apps.hvac.schemas import (
    StartupExclusionIn,
    StartupRebuildIn,
    TimeWindow,
)
from platform_server.apps.hvac.services import ac_dispatch
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_bound_units,
    load_configuration,
    restore_configuration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_extract import (
    merge_extents,
)
from platform_server.apps.hvac.services.ac_startup_queue import (
    ShardMessage,
    publish_shards,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    ExtractionRules,
)
from platform_server.apps.hvac.services.ac_startup_shards import (
    plan_months,
)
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

_logger = get_logger("platform.hvac.ac_startup")

_MAX_REASON = 500  # 分片失败原因最大长度


@dataclass(frozen=True)
class RebuildPlan:
    """一次重算批次创建的入队计划。"""

    batch: AcStartupBatch
    messages: tuple[ShardMessage, ...]

    def dispatch(self) -> "ShardDispatch":
        """生成与持久化实体解耦的分片投递载荷。"""
        return ShardDispatch(batch_id=self.batch.id, messages=self.messages)


@dataclass(frozen=True)
class ShardDispatch:
    """待投递的一批分片任务载荷。"""

    batch_id: uuid.UUID
    messages: tuple[ShardMessage, ...]


@dataclass(frozen=True)
class ResolvedWindow:
    """经数据源可用范围裁剪后的抽取时间窗。"""

    window: TimeWindow
    is_clamped: bool
    sources: frozenset[str]


async def resolve_window(
    sessions: Sessions,
    reader: AcSourceReader,
    *,
    room_id: uuid.UUID,
    asked: StartupRebuildIn,
) -> ResolvedWindow:
    """解析并裁剪房间重算请求的时间区间。

    Args: sessions, reader, room_id, asked。
    """
    async with sessions.session() as read:
        await _require_room(read, room_id)
        units = await load_bound_units(read, room_id)
    if asked.window_start is not None and asked.window_end is not None:
        _require_ordered(asked.window_start, asked.window_end)
    if not units:
        raise StartupSourceUnbound(
            "房间没有已绑定分钟数据源的空调，请先配置数据源"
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
    return ResolvedWindow(
        window=TimeWindow(start=start, end=end),
        is_clamped=_is_clamped(asked, start, end),
        sources=frozenset(unit.source_object for unit in units),
    )


def _is_clamped(
    asked: StartupRebuildIn, start: datetime, end: datetime
) -> bool:
    """判断请求的时间区间是否被数据源范围裁剪。Args: asked, start, end。"""
    trimmed_start = (
        asked.window_start is not None and asked.window_start < start
    )
    trimmed_end = asked.window_end is not None and asked.window_end > end
    return trimmed_start or trimmed_end


def _require_ordered(start: datetime, end: datetime) -> None:
    """校验时间区间起点早于终点。Args: start, end。"""
    if start >= end:
        raise TimeRangeInvalid("区间左端必须早于右端")


async def request_rebuild(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    window: TimeWindow | ResolvedWindow,
    rules: ExtractionRules,
    timezone: str,
) -> RebuildPlan:
    """创建重算批次并登记待执行分片任务。

    Args: session, room_id, window, rules, timezone。
    """
    await _require_room(session, room_id)
    await room_crud.lock_configuration(session, frozenset({room_id}))
    await _require_no_running_batch(session, room_id)
    configuration = await load_configuration(
        session, room_id, timezone=timezone, rules=rules
    )
    if isinstance(window, ResolvedWindow):
        if window.sources != frozenset(
            unit.source_object for unit in configuration.units
        ):
            raise Conflict(
                "读取数据范围期间房间的数据源绑定已变更，请重新选择范围"
            )
        window = window.window
    months = plan_months(window.start, window.end)
    if not months:
        raise TimeRangeInvalid("抽取区间为空，无法切出任何分片")
    batch = _new_batch(room_id, window=window, rules=rules, shards=len(months))
    batch.configuration_snapshot = configuration.snapshot()
    batch.params_fingerprint = configuration.fingerprint()
    session.add(batch)
    await session.flush()
    await ac_startup_shard_crud.seed(session, batch.id, months)
    messages = _stage_shards(session, batch, months)
    await commit_before_receipt(session)
    _logger.info(
        "ac_startup_batch_requested",
        "抽取批次已入队",
        room_id=str(room_id),
        batch_id=str(batch.id),
        shard_total=len(months),
    )
    return RebuildPlan(batch=batch, messages=messages)


def _stage_shards(
    session: AsyncSession, batch: AcStartupBatch, months: list[str]
) -> tuple[ShardMessage, ...]:
    """为批次各月份生成并暂存分片投递记录。Args: session, batch, months。"""
    traceparent = current_traceparent()
    messages: list[ShardMessage] = []
    for month in months:
        dispatch_id = uuid7()
        message = ShardMessage(
            batch.id, batch.room_id, month, traceparent, dispatch_id
        )
        ac_dispatch.stage_dispatch(
            session, dispatch_id, ac_dispatch.SHARD, message.to_fields()
        )
        messages.append(message)
    return tuple(messages)


def _new_batch(
    room_id: uuid.UUID,
    *,
    window: TimeWindow,
    rules: ExtractionRules,
    shards: int,
) -> AcStartupBatch:
    """构造初始运行中的抽取批次实体。Args: room_id, window, rules, shards。"""
    return AcStartupBatch(
        room_id=room_id,
        params_fingerprint=rules.fingerprint(),
        logic_version=LOGIC_VERSION,
        window_start=window.start,
        window_end=window.end,
        status=BATCH_STATUS_RUNNING,
        is_current=False,
        shard_total=shards,
        shard_done=0,
    )


async def finalize_if_complete(
    session: AsyncSession, batch_id: uuid.UUID
) -> AcStartupBatch | None:
    """在全部分片完成后收尾并切换当前批次。Args: session, batch_id。"""
    batch = await ac_startup_batch_crud.lock(session, batch_id)
    if batch is None or batch.status != BATCH_STATUS_RUNNING:
        return None
    counts = await ac_startup_shard_crud.count_by_status(session, batch_id)
    batch.shard_done = counts.get(SHARD_STATUS_DONE, 0)
    episodes = await ac_startup_episode_crud.count_by_outcome(session, batch.id)
    batch.episode_count = sum(episodes.values())
    if counts.get(SHARD_STATUS_FAILED, 0):
        return await _fail(session, batch)
    if not _is_complete(batch, counts):
        return None
    if not await _configuration_current(session, batch):
        return await _fail_stale(session, batch)
    return await _publish(session, batch)


def _is_complete(batch: AcStartupBatch, counts: dict[str, int]) -> bool:
    """判断批次全部分片是否均已完成。Args: batch, counts。"""
    return (
        batch.shard_done == batch.shard_total
        and sum(counts.values()) == batch.shard_total
    )


async def _fail(session: AsyncSession, batch: AcStartupBatch) -> AcStartupBatch:
    """将抽取批次标记为失败状态。Args: session, batch。"""
    batch.status = BATCH_STATUS_FAILED
    await session.flush()
    _logger.error(
        "ac_startup_batch_failed",
        "抽取批次有分片失败，当前批次保持不变",
        room_id=str(batch.room_id),
        batch_id=str(batch.id),
    )
    return batch


async def _fail_stale(
    session: AsyncSession, batch: AcStartupBatch
) -> AcStartupBatch:
    """因房间配置变更而作废并标记批次失败。Args: session, batch。"""
    batch.status = BATCH_STATUS_FAILED
    await session.flush()
    _logger.warning(
        "ac_startup_batch_config_changed",
        "抽取期间房间配置已变化，批次作废，当前批次保持不变",
        room_id=str(batch.room_id),
        batch_id=str(batch.id),
    )
    return batch


async def _publish(
    session: AsyncSession, batch: AcStartupBatch
) -> AcStartupBatch:
    """将已完成批次切换为当前批次并清理历史批次。Args: session, batch。"""
    batch.unmatched_exclusion_count = (
        await ac_startup_exclusion_crud.count_unmatched(
            session, room_id=batch.room_id, batch_id=batch.id
        )
    )
    batch.status = BATCH_STATUS_READY
    await ac_startup_batch_crud.promote_current(session, batch)
    pruned = await ac_startup_batch_crud.prune(
        session, batch.room_id, keep=BATCH_RETENTION
    )
    _logger.info(
        "ac_startup_batch_ready",
        "抽取批次已切换为当前批次",
        room_id=str(batch.room_id),
        batch_id=str(batch.id),
        episode_count=batch.episode_count,
        unmatched_exclusions=batch.unmatched_exclusion_count,
        pruned=len(pruned),
    )
    return batch


async def fail_shard(
    session: AsyncSession, message: ShardMessage, *, reason: str
) -> None:
    """记录指定分片失败状态。Args: session, message, reason。"""
    batch = await ac_startup_batch_crud.lock(session, message.batch_id)
    if batch is None:
        return
    if batch.status != BATCH_STATUS_RUNNING:
        await ac_startup_shard_crud.settle_pending(
            session,
            AcStartupShard(batch_id=batch.id, month=message.month),
            status=SHARD_STATUS_SKIPPED,
            error="批次已停止抽取",
        )
        return
    text = reason.strip()[:_MAX_REASON] or "未说明原因"
    settled = await ac_startup_shard_crud.settle_pending(
        session,
        AcStartupShard(batch_id=message.batch_id, month=message.month),
        status=SHARD_STATUS_FAILED,
        error=text,
    )
    if not settled:
        return
    _logger.error(
        "ac_startup_shard_failed",
        "分片抽取失败",
        batch_id=str(message.batch_id),
        month=message.month,
        reason=text,
    )


async def _require_room(session: AsyncSession, room_id: uuid.UUID) -> None:
    """校验房间存在，不存在时抛出未找到异常。Args: session, room_id。"""
    if await room_crud.get(session, room_id) is None:
        raise RoomNotFound("房间不存在")


async def _require_no_running_batch(
    session: AsyncSession, room_id: uuid.UUID
) -> None:
    """校验房间当前没有正在运行的抽取批次。Args: session, room_id。"""
    if await ac_startup_batch_crud.find_running(session, room_id) is not None:
        raise StartupRebuildInProgress("这个房间已经有一次抽取在跑，请稍候")


async def dispatch_shards(
    stream: StreamLike,
    database: Sessions,
    *,
    target: StreamGroup,
    plan: ShardDispatch,
) -> None:
    """将计划中的分片任务投递到任务流。Args: stream, database, target, plan。"""
    dispatch_ids = tuple(
        message.dispatch_id
        for message in plan.messages
        if message.dispatch_id is not None
    )
    if len(dispatch_ids) == len(plan.messages):
        await ac_dispatch.publish_waiting(
            database, stream, {ac_dispatch.SHARD: target.stream}, dispatch_ids
        )
        return
    try:
        await publish_shards(
            stream, target=target, messages=list(plan.messages)
        )
    except Exception as error:
        _logger.error(
            "ac_startup_dispatch_failed",
            "分片任务未能入队，批次判失败",
            batch_id=str(plan.batch_id),
            error=error,
        )
        await _open_and_fail(database, plan.batch_id)


async def fail_batch(
    session: AsyncSession, batch_id: uuid.UUID
) -> AcStartupBatch | None:
    """将运行中的批次标记为失败，非运行中则忽略。Args: session, batch_id。"""
    batch = await ac_startup_batch_crud.lock(session, batch_id)
    if batch is None or batch.status != BATCH_STATUS_RUNNING:
        return None
    return await _fail(session, batch)


async def _open_and_fail(database: Sessions, batch_id: uuid.UUID) -> None:
    """在新会话中将批次标记为失败。Args: database, batch_id。"""
    try:
        async with database.session() as session:
            await fail_batch(session, batch_id)
    except Exception as error:  # pragma: no cover - 依赖库同时不可用
        _logger.error(
            "ac_startup_batch_failure_unrecorded",
            "批次失败状态未能落库",
            batch_id=str(batch_id),
            error=error,
        )


async def put_exclusion(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    started_at: datetime,
    payload: StartupExclusionIn,
    excluded_by: str,
) -> AcStartupExclusion:
    """写入或更新指定开机时刻的人工排除记录。

    Args: session, room_id, started_at, payload, excluded_by。
    """
    await _require_room(session, room_id)
    await ac_startup_exclusion_crud.upsert(
        session,
        AcStartupExclusion(
            room_id=room_id,
            started_at=started_at,
            reason=payload.reason,
            excluded_by=excluded_by,
        ),
    )
    await session.flush()
    _logger.info(
        "ac_startup_exclusion_set",
        "开机事件已人工排除",
        room_id=str(room_id),
        started_at=started_at.isoformat(),
    )
    found = await ac_startup_exclusion_crud.find(
        session, room_id=room_id, started_at=started_at
    )
    if found is None:  # pragma: no cover - 刚写完必然取得到
        raise RoomNotFound("人工排除写入后未能取回")
    return found


async def delete_exclusion(
    session: AsyncSession, *, room_id: uuid.UUID, started_at: datetime
) -> None:
    """删除指定开机时刻的人工排除记录。Args: session, room_id, started_at。"""
    await _require_room(session, room_id)
    removed = await ac_startup_exclusion_crud.delete_by_key(
        session, room_id, started_at
    )
    if removed:
        _logger.info(
            "ac_startup_exclusion_cleared",
            "人工排除已取消",
            room_id=str(room_id),
            started_at=started_at.isoformat(),
        )


async def _configuration_current(
    session: AsyncSession, batch: AcStartupBatch
) -> bool:
    """校验房间当前配置指纹与批次快照是否一致。Args: session, batch。"""
    if batch.configuration_snapshot is None:
        return False
    saved = restore_configuration(batch.configuration_snapshot)
    current = await load_configuration(
        session,
        batch.room_id,
        timezone=saved.timezone,
        rules=saved.rules,
        should_lock_units=True,
    )
    return current.fingerprint() == batch.params_fingerprint
