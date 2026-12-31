"""房间每日开机事件增量追加服务，口径见 docs/AC_PUBLISH_DESIGN.md §6。"""

import uuid
from dataclasses import replace
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    ac_startup_batch_crud,
    ac_startup_episode_crud,
)
from platform_server.apps.hvac.models import AcStartupBatch
from platform_server.apps.hvac.schemas import TimeWindow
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
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
    batch_context,
    extract_window,
    resolve_predictions,
    to_episode_row,
)
from platform_server.apps.hvac.services.ac_startup_prediction_recorder import (
    episode_key,
    persist_new_predictions,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    Episode,
    fingerprint_logic_version,
)
from platform_server.apps.hvac.services.ac_startup_shards import (
    ExtractRange,
    daily_range,
)
from platform_server.apps.hvac.services.sessions import Sessions

__all__ = [
    "DAILY_RUN_APPENDED",
    "DAILY_RUN_SKIPPED",
    "DailyRun",
    "append_day",
    "day_bounds",
    "format_business_date",
    "local_today",
    "parse_business_date",
    "rooms_with_current_batch",
]

_DATE_FORMAT = "%Y-%m-%d"  # 业务日期格式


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

    async def load_config(
        session: AsyncSession, *, should_lock_units: bool = False
    ) -> RoomConfiguration:
        """按开机抽取规则加载房间当前配置。Args: session, should_lock_units。"""
        return await load_configuration(
            session,
            room_id,
            timezone=timezone,
            rules=context.rules,
            should_lock_units=should_lock_units,
        )

    async def extract(
        frozen: ExtractionContext, window: ExtractRange
    ) -> list[Episode]:
        """抽取单个日增量时间窗内的开机事件。Args: frozen, window。"""
        return await extract_window(frozen, window=window)

    spec = DailyAppendSpec(
        find_current=ac_startup_batch_crud.find_current,
        load_config=load_config,
        with_configuration=lambda item, config: replace(
            item, configuration=config
        ),
        fingerprint_mismatch=_fingerprint_mismatch,
        to_batch_context=batch_context,
        build_window=lambda bounds, raw, _frozen: daily_range(
            bounds.start, bounds.end, rules=raw.rules
        ),
        extract_window=extract,
        resolve_predictions=resolve_predictions,
        expected_fingerprint=lambda current, _frozen: current.fingerprint(),
        episode_key=episode_key,
        to_episode_row=to_episode_row,
        replace_window=ac_startup_episode_crud.replace_window,
        persist_predictions=persist_new_predictions,
        count_episodes=ac_startup_episode_crud.count_by_batch,
        no_batch_reason="这个房间还没有当前批次，先做一次全量抽取",
        no_snapshot_reason="当前批次缺少配置快照，请先全量重算",
        drift_reason="抽取期间当前批次或配置发生变化，请全量重算",
    )
    return await append_daily_window(
        sessions,
        context,
        room_id=room_id,
        bounds=day_bounds(day, timezone),
        spec=spec,
    )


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


async def rooms_with_current_batch(session: AsyncSession) -> list[uuid.UUID]:
    """查询存在当前批次的全部房间标识。Args: session。"""
    return await ac_startup_batch_crud.rooms_with_current(session)
