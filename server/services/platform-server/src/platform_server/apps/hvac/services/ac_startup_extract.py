"""开机事件分片抽取服务，负责取数、事件抽取与按归属区间写入。

批次生命周期见 `ac_startup_service.py`。
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace
from functools import partial

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    PredictionKey,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_shard_crud,
)
from platform_server.apps.hvac.datasets import (
    DATASET_RAW_MINUTE,
    find_dataset,
    metric_keys,
)
from platform_server.apps.hvac.models import (
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupShard,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
    restore_configuration,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceExtent,
    SourceRow,
)
from platform_server.apps.hvac.services.ac_startup_frames import (
    build_frames,
    compliant_at,
)
from platform_server.apps.hvac.services.ac_startup_prediction_recorder import (
    PredictionContext,
    ResolvedPrediction,
    episode_key,
    persist_new_predictions,
    resolve_for_extraction,
)
from platform_server.apps.hvac.services.ac_startup_queue import ShardMessage
from platform_server.apps.hvac.services.ac_startup_rules import (
    Episode,
    ExtractionRules,
    extract_episodes,
)
from platform_server.apps.hvac.services.ac_startup_shards import (
    ExtractRange,
    shard_range,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_RUNNING,
    SHARD_STATUS_DONE,
    SHARD_STATUS_SKIPPED,
)

_RAW_DATASET = find_dataset(DATASET_RAW_MINUTE)  # 原始分钟数据集定义
# 抽取读取的指标列
_RAW_COLUMNS = metric_keys(_RAW_DATASET) if _RAW_DATASET else ()

SHARD_RUN_EXTRACTED = "extracted"  # 分片结果：已抽取
SHARD_RUN_SKIPPED = "skipped"  # 分片结果：已跳过
SHARD_RUN_ORPHANED = "orphaned"  # 分片结果：批次不存在


@dataclass(frozen=True)
class ExtractionContext:
    """执行单分片抽取所需的依赖对象与运行参数。"""

    reader: AcSourceReader
    rules: ExtractionRules
    max_rows: int
    configuration: RoomConfiguration | None = None
    inference: WorkflowInference | None = None


@dataclass(frozen=True)
class ShardRun:
    """单分片抽取的执行结果。"""

    outcome: str
    episode_count: int = 0
    reason: str | None = None


async def run_shard(
    sessions: Sessions, context: ExtractionContext, message: ShardMessage
) -> ShardRun:
    """执行单个月份分片的抽取与状态结算。Args: sessions, context, message。"""
    async with sessions.session() as read:
        batch = await ac_startup_batch_crud.get(read, message.batch_id)
        if batch is None or batch.status != BATCH_STATUS_RUNNING:
            return await _inactive(read, batch, message.month)
        room_id = batch.room_id
        frozen = batch_context(batch, context)
        window = shard_range(
            message.month,
            window_start=batch.window_start,
            window_end=batch.window_end,
            rules=context.rules,
        )
    episodes = await extract_window(frozen, window=window)
    predictions = await resolve_predictions(sessions, frozen, room_id, episodes)
    async with sessions.session() as write:
        current = await ac_startup_batch_crud.lock(write, message.batch_id)
        if current is None or current.status != BATCH_STATUS_RUNNING:
            return await _inactive(write, current, message.month)
        settled = await ac_startup_shard_crud.settle_pending(
            write,
            AcStartupShard(batch_id=current.id, month=message.month),
            status=SHARD_STATUS_DONE,
        )
        if not settled:
            return ShardRun(outcome=SHARD_RUN_SKIPPED, reason="分片已结算")
        await ac_startup_episode_crud.upsert_many(
            write,
            [
                to_episode_row(
                    current, item, predictions.get(episode_key(item))
                )
                for item in episodes
            ],
        )
        await persist_new_predictions(write, current.room_id, predictions)
    return ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=len(episodes))


async def resolve_predictions(
    sessions: Sessions,
    context: ExtractionContext,
    room_id: uuid.UUID,
    episodes: Sequence[Episode],
) -> dict[PredictionKey, ResolvedPrediction]:
    """抽取后在事务外解析已有留存预测或按时间线计算新预测。

    Args: sessions, context, room_id, episodes。
    """
    if not episodes or context.configuration is None:
        return {}
    prediction_context = PredictionContext(
        room_id=room_id,
        reader=context.reader,
        inference=context.inference,
        configuration=context.configuration,
    )
    return await resolve_for_extraction(sessions, prediction_context, episodes)


async def _inactive(
    session: AsyncSession, batch: AcStartupBatch | None, month: str
) -> ShardRun:
    """当批次不可运行时跳过抽取并结算分片。Args: session, batch, month。"""
    if batch is None:
        return ShardRun(outcome=SHARD_RUN_ORPHANED, reason="批次已不存在")
    reason = f"批次已不在跑（{batch.status}），这一片不再抽取"
    await ac_startup_shard_crud.settle_pending(
        session,
        AcStartupShard(batch_id=batch.id, month=month),
        status=SHARD_STATUS_SKIPPED,
        error=reason,
    )
    return ShardRun(outcome=SHARD_RUN_SKIPPED, reason=reason)


async def extract_window(
    context: ExtractionContext,
    *,
    window: ExtractRange,
) -> list[Episode]:
    """抽取指定窗口内的开机事件并仅保留归属本窗口的记录。

    Args: context, window。
    """
    if context.configuration is None:
        raise ValueError("批次缺少配置快照，请全量重算")
    units = context.configuration.units
    if not units:
        return []
    rows = {
        bound.unit.serial: _require_untruncated(
            bound.unit.serial,
            await context.reader.fetch_samples(
                source_object=bound.source_object,
                columns=_RAW_COLUMNS,
                window=TimeWindow(start=window.read_start, end=window.read_end),
                row_limit=context.max_rows,
            ),
            max_rows=context.max_rows,
        )
        for bound in units
    }
    room_units = [bound.unit for bound in units]
    timezone = context.reader.timezone
    frames = build_frames(room_units, rows, timezone=timezone)
    found = extract_episodes(
        frames,
        rules=context.rules,
        compliance=partial(compliant_at, units=room_units, timezone=timezone),
    )
    return [item for item in found if window.owns(item.started_at)]


def _require_untruncated(
    serial: str, rows: list[SourceRow], *, max_rows: int
) -> list[SourceRow]:
    """校验读取行数未达到截断上限。Args: serial, rows, max_rows。"""
    if len(rows) >= max_rows:
        raise ValueError(f"{serial} 取数达到上限 {max_rows} 行，结果会被截断")
    return rows


def to_episode_row(
    batch: AcStartupBatch,
    episode: Episode,
    prediction: ResolvedPrediction | None = None,
) -> AcStartupEpisode:
    """将抽取事件转换为持久化事件行。

    Args: batch, episode, prediction。
    """
    return AcStartupEpisode(
        batch_id=batch.id,
        room_id=batch.room_id,
        started_at=episode.started_at,
        running_set=list(episode.running_set),
        complied_at=episode.complied_at,
        duration_minutes=episode.duration_minutes,
        outcome=episode.outcome,
        readings={
            serial: dict(values) for serial, values in episode.readings.items()
        },
        idle_minutes=episode.idle_minutes,
        predicted_duration_minutes=(
            prediction.predicted_duration_minutes
            if prediction is not None
            else None
        ),
        predicted_model_id=(
            prediction.predicted_model_id if prediction is not None else None
        ),
        predicted_model_version_id=(
            prediction.predicted_model_version_id
            if prediction is not None
            else None
        ),
        prediction_source=(
            prediction.prediction_source if prediction is not None else None
        ),
    )


async def merge_extents(
    reader: AcSourceReader, units: Sequence[BoundUnit]
) -> SourceExtent | None:
    """查询各绑定数据源的时间跨度并计算并集。Args: reader, units。"""
    if not units:
        return None
    found = [
        extent
        for extent in [
            await reader.fetch_extent(bound.source_object) for bound in units
        ]
        if extent is not None
    ]
    if not found:
        return None
    return SourceExtent(
        start=min(extent.start for extent in found),
        end=max(extent.end for extent in found),
    )


def batch_context(
    batch: AcStartupBatch, context: ExtractionContext
) -> ExtractionContext:
    """依据批次快照构建并校验抽取上下文。Args: batch, context。"""
    if batch.configuration_snapshot is None:
        raise ValueError("批次缺少季节配置快照，请全量重算")
    configuration = restore_configuration(batch.configuration_snapshot)
    if (
        configuration.rules_fingerprint != context.rules.fingerprint()
        or configuration.timezone != context.reader.timezone
    ):
        raise ValueError("抽取规则或业务时区已变更，请全量重算")
    if configuration.fingerprint() != batch.params_fingerprint:
        raise ValueError("批次配置快照与指纹不一致，请全量重算")
    return replace(context, configuration=configuration)
