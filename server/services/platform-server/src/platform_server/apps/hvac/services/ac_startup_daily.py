"""房间每日开机事件增量追加服务，口径见 docs/AC_PUBLISH_DESIGN.md §6。"""

import uuid
from dataclasses import dataclass, replace
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from platform_server.apps.hvac.crud import (
    PredictionKey,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
)
from platform_server.apps.hvac.models import AcStartupBatch
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
    batch_context,
    extract_window,
    resolve_predictions,
    to_episode_row,
)
from platform_server.apps.hvac.services.ac_startup_prediction_recorder import (
    ResolvedPrediction,
    episode_key,
    persist_new_predictions,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    Episode,
    fingerprint_logic_version,
)
from platform_server.apps.hvac.services.ac_startup_shards import daily_range
from platform_server.apps.hvac.services.sessions import Sessions

_logger = get_logger("platform.hvac.ac_startup_daily")

DAILY_RUN_APPENDED = "appended"  # 日增量结果：已追加
DAILY_RUN_SKIPPED = "skipped"  # 日增量结果：已跳过

_DATE_FORMAT = "%Y-%m-%d"  # 业务日期格式


@dataclass(frozen=True)
class DailyRun:
    """一次日增量的执行结果。"""

    outcome: str
    appended: int = 0
    replaced: int = 0
    reason: str | None = None


def parse_business_date(raw: str) -> date | None:
    """解析 YYYY-MM-DD 格式的业务日期。Args: raw。"""
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def format_business_date(day: date) -> str:
    """将业务日期格式化为 YYYY-MM-DD 字符串。Args: day。"""
    return day.strftime(_DATE_FORMAT)


def local_today(timezone: str, *, now: datetime) -> date:
    """获取指定时刻在业务时区对应的日期。Args: timezone, now。"""
    return now.astimezone(ZoneInfo(timezone)).date()


def day_bounds(day: date, timezone: str) -> TimeWindow:
    """计算业务日在业务时区对应的起止时间窗。Args: day, timezone。"""
    zone = ZoneInfo(timezone)
    start = datetime.combine(day, time.min, tzinfo=zone)
    return TimeWindow(start=start, end=start + timedelta(days=1))


async def append_day(
    sessions: Sessions,
    context: ExtractionContext,
    *,
    room_id: uuid.UUID,
    day: date,
    timezone: str,
) -> DailyRun:
    """将指定业务日的开机事件追加到房间当前批次。

    Args: sessions, context, room_id, day, timezone。
    """
    async with sessions.session() as read:
        prepared = await _daily_snapshot(read, context, room_id, timezone)
    if isinstance(prepared, DailyRun):
        return prepared
    batch_id, frozen = prepared
    bounds = day_bounds(day, timezone)
    window = daily_range(bounds.start, bounds.end, rules=context.rules)
    episodes = await extract_window(frozen, window=window)
    predictions = await resolve_predictions(sessions, frozen, room_id, episodes)
    async with sessions.session() as write:
        current = await load_configuration(
            write,
            room_id,
            timezone=timezone,
            rules=context.rules,
            should_lock_units=True,
        )
        batch = await ac_startup_batch_crud.find_current(
            write, room_id, should_lock=True
        )
        if (
            batch is None
            or batch.id != batch_id
            or current.fingerprint() != batch.params_fingerprint
        ):
            return DailyRun(
                outcome=DAILY_RUN_SKIPPED,
                reason="抽取期间当前批次或配置发生变化，请全量重算",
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
    context: ExtractionContext,
    room_id: uuid.UUID,
    timezone: str,
) -> tuple[uuid.UUID, ExtractionContext] | DailyRun:
    """准备日增量所需的当前批次与抽取上下文。

    Args: session, context, room_id, timezone。
    """
    batch = await ac_startup_batch_crud.find_current(session, room_id)
    if batch is None:
        return DailyRun(
            outcome=DAILY_RUN_SKIPPED,
            reason="这个房间还没有当前批次，先做一次全量抽取",
        )
    configuration = await load_configuration(
        session, room_id, timezone=timezone, rules=context.rules
    )
    context = replace(context, configuration=configuration)
    if batch.configuration_snapshot is None:
        return DailyRun(
            outcome=DAILY_RUN_SKIPPED,
            reason="当前批次缺少配置快照，请先全量重算",
        )
    mismatch = _fingerprint_mismatch(batch, context)
    if mismatch is not None:
        return DailyRun(outcome=DAILY_RUN_SKIPPED, reason=mismatch)
    return batch.id, batch_context(batch, context)


def _fingerprint_mismatch(
    batch: AcStartupBatch, context: ExtractionContext
) -> str | None:
    """检查批次规则及参数指纹与当前配置是否一致。Args: batch, context。"""
    if fingerprint_logic_version(batch.logic_version) != (
        fingerprint_logic_version(LOGIC_VERSION)
    ):
        return (
            f"当前批次按抽取逻辑 v{batch.logic_version} 算，"
            f"现在是 v{LOGIC_VERSION}，请先全量重算"
        )
    expected = (
        context.configuration.fingerprint()
        if context.configuration is not None
        else context.rules.fingerprint()
    )
    if (
        batch.configuration_snapshot is None
        or batch.params_fingerprint != expected
    ):
        return "当前批次的抽取参数与现在这套不符，请先全量重算"
    return None


async def _append(
    session: AsyncSession,
    *,
    batch: AcStartupBatch,
    window: TimeWindow,
    episodes: list[Episode],
    predictions: dict[PredictionKey, ResolvedPrediction],
) -> DailyRun:
    """按窗口替换批次中的开机事件并更新预测与统计。

    Args: session, batch, window, episodes, predictions。
    """
    replaced = await ac_startup_episode_crud.replace_window(
        session,
        batch_id=batch.id,
        window=window,
        episodes=[
            to_episode_row(
                batch, episode, predictions.get(episode_key(episode))
            )
            for episode in episodes
        ],
    )
    await persist_new_predictions(session, batch.room_id, predictions)
    await _extend(session, batch, until=window.end)
    return DailyRun(
        outcome=DAILY_RUN_APPENDED,
        appended=len(episodes),
        replaced=replaced,
    )


async def _extend(
    session: AsyncSession, batch: AcStartupBatch, *, until: datetime
) -> None:
    """更新批次窗口右端并重算事件总数。Args: session, batch, until。"""
    batch.window_end = max(batch.window_end, until)
    batch.episode_count = await ac_startup_episode_crud.count_by_batch(
        session, batch.id
    )
    await session.flush()


async def rooms_with_current_batch(session: AsyncSession) -> list[uuid.UUID]:
    """查询存在当前批次的全部房间标识。Args: session。"""
    return await ac_startup_batch_crud.rooms_with_current(session)
