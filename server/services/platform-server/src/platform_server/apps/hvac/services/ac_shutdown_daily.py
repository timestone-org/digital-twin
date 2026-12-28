"""关机事件每日增量：把刚过去那一天的关机事件整窗替换追进当前关机批次。"""

import uuid
from dataclasses import replace
from datetime import date, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    PredictionKey,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
)
from platform_server.apps.hvac.models import AcShutdownBatch
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
    extract_shutdown_window,
    resolve_shutdown_predictions,
    shutdown_batch_context,
    to_shutdown_episode_row,
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_recorder import (
    ResolvedShutdownPrediction,
    persist_new_shutdown_predictions,
    shutdown_episode_key,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    SHUTDOWN_LOGIC_VERSION,
    ShutdownEpisode,
    shutdown_daily_range,
    shutdown_fingerprint,
)
from platform_server.apps.hvac.services.ac_startup_daily import (
    DAILY_RUN_APPENDED,
    DAILY_RUN_SKIPPED,
    DailyRun,
    day_bounds,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.sessions import Sessions


async def append_shutdown_day(
    sessions: Sessions,
    context: ShutdownExtractionContext,
    *,
    room_id: uuid.UUID,
    day: date,
    timezone: str,
) -> DailyRun:
    """把一个业务日的关机事件整窗替换追进房间的当前关机批次。

    Args: sessions, context, room_id, day, timezone。
    """
    async with sessions.session() as read:
        prepared = await _daily_snapshot(read, context, room_id, timezone)
    if isinstance(prepared, DailyRun):
        return prepared
    batch_id, frozen = prepared
    bounds = day_bounds(day, timezone)
    window = shutdown_daily_range(bounds.start, bounds.end, rules=frozen.rules)
    episodes = await extract_shutdown_window(frozen, window=window)
    predictions = await resolve_shutdown_predictions(
        sessions, frozen, room_id, episodes
    )
    async with sessions.session() as write:
        current = await load_configuration(
            write,
            room_id,
            timezone=timezone,
            rules=ExtractionRules(),
            should_lock_units=True,
        )
        batch = await ac_shutdown_batch_crud.find_current(
            write, room_id, should_lock=True
        )
        if (
            batch is None
            or batch.id != batch_id
            or shutdown_fingerprint(current, frozen.rules)
            != batch.params_fingerprint
        ):
            return DailyRun(
                outcome=DAILY_RUN_SKIPPED,
                reason="抽取期间关机当前批次或配置发生变化，请全量重算",
            )
        return await _append(
            write,
            batch=batch,
            window=TimeWindow(start=window.write_start, end=window.write_end),
            episodes=episodes,
            predictions=predictions,
        )


async def _daily_snapshot(
    session: AsyncSession,
    context: ShutdownExtractionContext,
    room_id: uuid.UUID,
    timezone: str,
) -> tuple[uuid.UUID, ShutdownExtractionContext] | DailyRun:
    batch = await ac_shutdown_batch_crud.find_current(session, room_id)
    if batch is None:
        return DailyRun(
            outcome=DAILY_RUN_SKIPPED,
            reason="这个房间还没有关机事件当前批次，先做一次全量抽取",
        )
    configuration = await load_configuration(
        session, room_id, timezone=timezone, rules=ExtractionRules()
    )
    context = replace(context, configuration=configuration)
    if batch.configuration_snapshot is None:
        return DailyRun(
            outcome=DAILY_RUN_SKIPPED,
            reason="当前关机批次缺少配置快照，请先全量重算",
        )
    mismatch = _fingerprint_mismatch(batch, context)
    if mismatch is not None:
        return DailyRun(outcome=DAILY_RUN_SKIPPED, reason=mismatch)
    return batch.id, shutdown_batch_context(batch, context)


def _fingerprint_mismatch(
    batch: AcShutdownBatch, context: ShutdownExtractionContext
) -> str | None:
    if batch.logic_version != SHUTDOWN_LOGIC_VERSION:
        return (
            f"当前关机批次按抽取逻辑 v{batch.logic_version} 算，"
            f"现在是 v{SHUTDOWN_LOGIC_VERSION}，请先全量重算"
        )
    if context.configuration is None:
        return "房间配置不可用，请先全量重算"
    expected = shutdown_fingerprint(context.configuration, context.rules)
    if batch.params_fingerprint != expected:
        return "当前关机批次的抽取参数或房间配置已变更，请先全量重算"
    return None


async def _append(
    session: AsyncSession,
    *,
    batch: AcShutdownBatch,
    window: TimeWindow,
    episodes: list[ShutdownEpisode],
    predictions: dict[PredictionKey, ResolvedShutdownPrediction],
) -> DailyRun:
    replaced = await ac_shutdown_episode_crud.replace_window(
        session,
        batch_id=batch.id,
        window=window,
        episodes=[
            to_shutdown_episode_row(
                batch, episode, predictions.get(shutdown_episode_key(episode))
            )
            for episode in episodes
        ],
    )
    await persist_new_shutdown_predictions(session, batch.room_id, predictions)
    await _extend(session, batch, until=window.end)
    return DailyRun(
        outcome=DAILY_RUN_APPENDED,
        appended=len(episodes),
        replaced=replaced,
    )


async def _extend(
    session: AsyncSession, batch: AcShutdownBatch, *, until: datetime
) -> None:
    batch.window_end = max(batch.window_end, until)
    batch.episode_count = await ac_shutdown_episode_crud.count_by_batch(
        session, batch.id
    )
    await session.flush()


async def rooms_with_current_shutdown_batch(
    session: AsyncSession,
) -> list[uuid.UUID]:
    """有关机当前批次的全部房间 ID（升序）。Args: session。"""
    return await ac_shutdown_batch_crud.rooms_with_current(session)
