"""关机事件每日增量：把刚过去那一天的关机事件整窗替换追进当前关机批次。"""

import uuid
from dataclasses import replace
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
)
from platform_server.apps.hvac.models import AcShutdownBatch
from platform_server.apps.hvac.services._daily_base import (
    DAILY_RUN_APPENDED,
    DAILY_RUN_SKIPPED,
    DailyAppendSpec,
    DailyRun,
    append_daily_window,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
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
    persist_new_shutdown_predictions,
    shutdown_episode_key,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    SHUTDOWN_LOGIC_VERSION,
    ShutdownEpisode,
    shutdown_daily_range,
    shutdown_fingerprint,
)
from platform_server.apps.hvac.services.ac_startup_daily import day_bounds
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_shards import ExtractRange
from platform_server.apps.hvac.services.sessions import Sessions

__all__ = [
    "DAILY_RUN_APPENDED",
    "DAILY_RUN_SKIPPED",
    "DailyRun",
    "append_shutdown_day",
    "rooms_with_current_shutdown_batch",
]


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

    async def load_config(
        session: AsyncSession, *, should_lock_units: bool = False
    ) -> RoomConfiguration:
        """按默认规则加载关机增量使用的房间当前配置。

        Args: session, should_lock_units。
        """
        return await load_configuration(
            session,
            room_id,
            timezone=timezone,
            rules=ExtractionRules(),
            should_lock_units=should_lock_units,
        )

    async def extract(
        frozen: ShutdownExtractionContext, window: ExtractRange
    ) -> list[ShutdownEpisode]:
        """抽取单个日增量时间窗内的关机事件。Args: frozen, window。"""
        return await extract_shutdown_window(frozen, window=window)

    spec = DailyAppendSpec(
        find_current=ac_shutdown_batch_crud.find_current,
        load_config=load_config,
        with_configuration=lambda item, config: replace(
            item, configuration=config
        ),
        fingerprint_mismatch=_fingerprint_mismatch,
        to_batch_context=shutdown_batch_context,
        build_window=lambda bounds, _raw, frozen: shutdown_daily_range(
            bounds.start, bounds.end, rules=frozen.rules
        ),
        extract_window=extract,
        resolve_predictions=resolve_shutdown_predictions,
        expected_fingerprint=lambda current, frozen: shutdown_fingerprint(
            current, frozen.rules
        ),
        episode_key=shutdown_episode_key,
        to_episode_row=to_shutdown_episode_row,
        replace_window=ac_shutdown_episode_crud.replace_window,
        persist_predictions=persist_new_shutdown_predictions,
        count_episodes=ac_shutdown_episode_crud.count_by_batch,
        no_batch_reason="这个房间还没有关机事件当前批次，先做一次全量抽取",
        no_snapshot_reason="当前关机批次缺少配置快照，请先全量重算",
        drift_reason="抽取期间关机当前批次或配置发生变化，请全量重算",
    )
    return await append_daily_window(
        sessions,
        context,
        room_id=room_id,
        bounds=day_bounds(day, timezone),
        spec=spec,
    )


def _fingerprint_mismatch(
    batch: AcShutdownBatch, context: ShutdownExtractionContext
) -> str | None:
    """检查关机批次规则与参数指纹是否与当前房间配置一致。

    Args: batch, context。
    """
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


async def rooms_with_current_shutdown_batch(
    session: AsyncSession,
) -> list[uuid.UUID]:
    """有关机当前批次的全部房间 ID（升序）。Args: session。"""
    return await ac_shutdown_batch_crud.rooms_with_current(session)
