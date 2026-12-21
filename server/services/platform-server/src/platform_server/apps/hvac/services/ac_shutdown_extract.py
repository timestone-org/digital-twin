"""跑一片关机抽取：取数、判定、解析预测并按归属区间落库。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    PredictionKey,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    ac_shutdown_shard_crud,
)
from platform_server.apps.hvac.datasets import (
    DATASET_RAW_MINUTE,
    find_dataset,
    metric_keys,
)
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownEpisode,
    AcShutdownShard,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_recorder import (
    ResolvedShutdownPrediction,
    ShutdownPredictionContext,
    persist_new_shutdown_predictions,
    resolve_shutdown_for_extraction,
    shutdown_episode_key,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownEpisode,
    ShutdownExtractionRules,
    extract_shutdown_episodes,
    restore_shutdown_configuration,
    shutdown_fingerprint,
    shutdown_shard_range,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.apps.hvac.services.ac_startup_extract import (
    SHARD_RUN_EXTRACTED,
    SHARD_RUN_ORPHANED,
    SHARD_RUN_SKIPPED,
    ShardRun,
)
from platform_server.apps.hvac.services.ac_startup_frames import build_frames
from platform_server.apps.hvac.services.ac_startup_queue import ShardMessage
from platform_server.apps.hvac.services.ac_startup_shards import ExtractRange
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_RUNNING,
    SHARD_STATUS_DONE,
    SHARD_STATUS_SKIPPED,
)

_RAW_DATASET = find_dataset(DATASET_RAW_MINUTE)
_RAW_COLUMNS = metric_keys(_RAW_DATASET) if _RAW_DATASET else ()


@dataclass(frozen=True)
class ShutdownExtractionContext:
    """跑一片关机抽取所需的协作对象与参数。"""

    reader: AcSourceReader
    rules: ShutdownExtractionRules
    max_rows: int
    configuration: RoomConfiguration | None = None
    inference: WorkflowInference | None = None


async def run_shutdown_shard(
    sessions: Sessions,
    context: ShutdownExtractionContext,
    message: ShardMessage,
) -> ShardRun:
    """在库外抽取关机分片并锁定批次结算。Args: sessions, context, message。"""
    async with sessions.session() as read:
        batch = await ac_shutdown_batch_crud.get(read, message.batch_id)
        if batch is None or batch.status != BATCH_STATUS_RUNNING:
            return await _inactive(read, batch, message.month)
        room_id = batch.room_id
        frozen = shutdown_batch_context(batch, context)
        window = shutdown_shard_range(
            message.month,
            window_start=batch.window_start,
            window_end=batch.window_end,
            rules=frozen.rules,
        )
    episodes = await extract_shutdown_window(frozen, window=window)
    predictions = await resolve_shutdown_predictions(
        sessions, frozen, room_id, episodes
    )
    async with sessions.session() as write:
        current = await ac_shutdown_batch_crud.lock(write, message.batch_id)
        if current is None or current.status != BATCH_STATUS_RUNNING:
            return await _inactive(write, current, message.month)
        settled = await ac_shutdown_shard_crud.settle_pending(
            write,
            AcShutdownShard(batch_id=current.id, month=message.month),
            status=SHARD_STATUS_DONE,
        )
        if not settled:
            return ShardRun(outcome=SHARD_RUN_SKIPPED, reason="分片已结算")
        await ac_shutdown_episode_crud.upsert_many(
            write,
            [
                to_shutdown_episode_row(
                    current, item, predictions.get(shutdown_episode_key(item))
                )
                for item in episodes
            ],
        )
        await persist_new_shutdown_predictions(
            write, current.room_id, predictions
        )
    return ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=len(episodes))


async def resolve_shutdown_predictions(
    sessions: Sessions,
    context: ShutdownExtractionContext,
    room_id: uuid.UUID,
    episodes: Sequence[ShutdownEpisode],
) -> dict[PredictionKey, ResolvedShutdownPrediction]:
    """抽取后在事务外解析关机预测留存或按时间线计算新预测。

    Args: sessions, context, room_id, episodes。
    """
    if not episodes or context.configuration is None:
        return {}
    prediction_context = ShutdownPredictionContext(
        room_id=room_id,
        inference=context.inference,
        configuration=context.configuration,
    )
    return await resolve_shutdown_for_extraction(
        sessions, prediction_context, episodes
    )


async def _inactive(
    session: AsyncSession, batch: AcShutdownBatch | None, month: str
) -> ShardRun:
    if batch is None:
        return ShardRun(outcome=SHARD_RUN_ORPHANED, reason="批次已不存在")
    reason = f"批次已不在跑（{batch.status}），这一片不再抽取"
    await ac_shutdown_shard_crud.settle_pending(
        session,
        AcShutdownShard(batch_id=batch.id, month=month),
        status=SHARD_STATUS_SKIPPED,
        error=reason,
    )
    return ShardRun(outcome=SHARD_RUN_SKIPPED, reason=reason)


async def extract_shutdown_window(
    context: ShutdownExtractionContext,
    *,
    window: ExtractRange,
) -> list[ShutdownEpisode]:
    """把一个取数区间抽成关机事件，仅保留归属区间内的事件。

    Args: context, window。
    """
    if context.configuration is None:
        raise ValueError("关机批次缺少配置快照，请全量重算")
    units = context.configuration.units
    if not units or len(units) != len(context.configuration.members):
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
    found = extract_shutdown_episodes(
        frames, units=room_units, timezone=timezone, rules=context.rules
    )
    return [item for item in found if window.owns(item.started_at)]


def _require_untruncated(
    serial: str, rows: list[SourceRow], *, max_rows: int
) -> list[SourceRow]:
    if len(rows) >= max_rows:
        raise ValueError(f"{serial} 取数达到上限 {max_rows} 行，结果会被截断")
    return rows


def to_shutdown_episode_row(
    batch: AcShutdownBatch,
    episode: ShutdownEpisode,
    prediction: ResolvedShutdownPrediction | None = None,
) -> AcShutdownEpisode:
    """抽取结果 → 关机事件 ORM 行。Args: batch, episode, prediction。"""
    return AcShutdownEpisode(
        batch_id=batch.id,
        room_id=batch.room_id,
        started_at=episode.started_at,
        running_set=list(episode.running_set),
        lost_at=episode.lost_at,
        loss_minutes=episode.loss_minutes,
        hold_minutes=episode.hold_minutes,
        outcome=episode.outcome,
        readings={
            serial: dict(values) for serial, values in episode.readings.items()
        },
        temp_slope_5m=episode.temp_slope_5m,
        humidity_slope_5m=episode.humidity_slope_5m,
        predicted_loss_minutes=(
            prediction.predicted_loss_minutes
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


def shutdown_batch_context(
    batch: AcShutdownBatch, context: ShutdownExtractionContext
) -> ShutdownExtractionContext:
    """固定关机批次快照；缺失或不兼容时要求重算。Args: batch, context。"""
    if batch.configuration_snapshot is None:
        raise ValueError("关机批次缺少配置快照，请全量重算")
    configuration, rules = restore_shutdown_configuration(
        batch.configuration_snapshot
    )
    if (
        rules.fingerprint() != context.rules.fingerprint()
        or configuration.timezone != context.reader.timezone
    ):
        raise ValueError("关机抽取规则或业务时区已变更，请全量重算")
    if shutdown_fingerprint(configuration, rules) != batch.params_fingerprint:
        raise ValueError("关机批次配置快照与指纹不一致，请全量重算")
    return replace(context, configuration=configuration, rules=rules)
