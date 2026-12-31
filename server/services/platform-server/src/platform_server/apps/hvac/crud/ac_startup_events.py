"""提供开机事件与人工排除记录的数据访问能力。"""

import uuid
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import and_, false, func, not_, or_, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from lib.db import dialect_name_of
from lib.utils.ids import uuid7
from platform_server.apps.hvac.crud._episode_base import (
    EpisodeCrudBase,
    EpisodeExclusionCrudBase,
    EpisodePage,
)
from platform_server.apps.hvac.models import (
    AcStartupEpisode,
    AcStartupExclusion,
)
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.startup_assessment import ColdStartAssessment
from platform_server.apps.hvac.startups import (
    OUTCOME_UNASSESSED,
    OUTCOME_USABLE,
)

_STARTUP_UPSERT_COLUMNS = (  # 开机事件冲突更新字段序列
    "room_id",
    "running_set",
    "complied_at",
    "duration_minutes",
    "outcome",
    "readings",
    "idle_minutes",
    "predicted_duration_minutes",
    "predicted_model_id",
    "predicted_model_version_id",
    "prediction_source",
)


class AcStartupEpisodeCrud(
    EpisodeCrudBase[AcStartupEpisode, AcStartupExclusion]
):
    """提供开机事件记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化开机事件数据访问对象。"""
        super().__init__(
            AcStartupEpisode,
            exclusion_model=AcStartupExclusion,
            predicted_column=AcStartupEpisode.predicted_duration_minutes,
            usable_outcome=OUTCOME_USABLE,
            upsert_update_columns=_STARTUP_UPSERT_COLUMNS,
        )

    def _episode_values(self, episode: AcStartupEpisode) -> dict[str, object]:
        """将开机事件实体转换为批量写入所需的字段映射。

        Args: episode。
        """
        return {
            "id": uuid7(),
            "batch_id": episode.batch_id,
            "room_id": episode.room_id,
            "started_at": episode.started_at,
            "running_set": list(episode.running_set),
            "complied_at": episode.complied_at,
            "duration_minutes": episode.duration_minutes,
            "outcome": episode.outcome,
            "readings": dict(episode.readings),
            "idle_minutes": episode.idle_minutes,
            "predicted_duration_minutes": episode.predicted_duration_minutes,
            "predicted_model_id": episode.predicted_model_id,
            "predicted_model_version_id": episode.predicted_model_version_id,
            "prediction_source": episode.prediction_source,
        }

    async def page_by_batch(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        window: EpisodePage,
        assessment: ColdStartAssessment | None = None,
    ) -> list[AcStartupEpisode]:
        """按过滤条件与起始时刻倒序分页查询批次开机事件。

        Args: session, batch_id, window, assessment。
        """
        outcome_clause = (
            _matches_outcome(
                window.outcome,
                assessment,
                dialect_name=dialect_name_of(session),
            )
            if window.outcome is not None
            else None
        )
        return await self._page_filtered(
            session,
            batch_id,
            window=window,
            outcome_clause=outcome_clause,
        )

    async def list_filtered_by_batch(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        filters: EpisodePage,
        assessment: ColdStartAssessment | None = None,
    ) -> list[AcStartupEpisode]:
        """按过滤条件读取批次内开机事件，按起始时刻升序。

        Args: session, batch_id, filters, assessment。
        """
        outcome_clause = (
            _matches_outcome(
                filters.outcome,
                assessment,
                dialect_name=dialect_name_of(session),
            )
            if filters.outcome is not None
            else None
        )
        return await self._list_filtered(
            session,
            batch_id,
            filters=filters,
            outcome_clause=outcome_clause,
        )

    async def coverage(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        assessment: ColdStartAssessment | None = None,
    ) -> list[tuple[list[str], int]]:
        """按可用样本量倒序统计指定批次内各运行组合的覆盖数。

        Args: session, batch_id, assessment。
        """
        return await self._coverage_matching(
            session,
            batch_id,
            outcome_clause=_matches_outcome(
                OUTCOME_USABLE,
                assessment,
                dialect_name=dialect_name_of(session),
            ),
        )


def _matches_outcome(
    outcome: str,
    assessment: ColdStartAssessment | None,
    *,
    dialect_name: str = "postgresql",
) -> ColumnElement[bool]:
    """构造按评估结果过滤开机事件的条件。

    Args: outcome, assessment, dialect_name。
    """
    raw = AcStartupEpisode.outcome
    was_usable = raw == OUTCOME_USABLE
    if outcome == OUTCOME_USABLE:
        return and_(
            was_usable, _assessable(assessment, dialect_name=dialect_name)
        )
    if outcome == OUTCOME_UNASSESSED:
        return or_(
            raw == outcome,
            and_(
                was_usable,
                not_(_assessable(assessment, dialect_name=dialect_name)),
            ),
        )
    return raw == outcome


def _fixed_utc_offset(timezone_name: str) -> str:
    """将 IANA 时区名换算为标准 ±HH:MM 偏移串供 MySQL 兜底转换。

    Args: timezone_name。
    """
    offset = datetime.now(UTC).astimezone(ZoneInfo(timezone_name)).utcoffset()
    total_minutes = int(offset.total_seconds() // 60) if offset else 0
    sign = "+" if total_minutes >= 0 else "-"
    hours, minutes = divmod(abs(total_minutes), 60)
    return f"{sign}{hours:02d}:{minutes:02d}"


def _assessable(
    assessment: ColdStartAssessment | None, *, dialect_name: str = "postgresql"
) -> ColumnElement[bool]:
    """构造判断开机时刻是否位于可评估季节范围内的条件。

    Args: assessment, dialect_name。
    """
    if assessment is None or assessment.is_always_assessable:
        return true()
    if dialect_name == "postgresql":
        day = func.to_char(
            func.timezone(assessment.timezone, AcStartupEpisode.started_at),
            "MM-DD",
        )
    else:
        fallback_offset = _fixed_utc_offset(assessment.timezone)
        local_ts = func.coalesce(
            func.convert_tz(
                AcStartupEpisode.started_at, "+00:00", assessment.timezone
            ),
            func.convert_tz(
                AcStartupEpisode.started_at, "+00:00", fallback_offset
            ),
        )
        day = func.date_format(local_ts, "%m-%d")
    return or_(
        false(),
        *(_is_winter(day, period) for period in assessment.winter_only),
        *(
            not_(_is_winter(day, period))
            for period in assessment.non_winter_only
        ),
    )


def _is_winter(
    day: ColumnElement[str], period: WinterPeriod
) -> ColumnElement[bool]:
    """构造判断日期是否落入指定冬季区间的条件。Args: day, period。"""
    if period.start <= period.end:
        return day.between(period.start, period.end)
    return or_(day >= period.start, day <= period.end)


class AcStartupExclusionCrud(
    EpisodeExclusionCrudBase[AcStartupExclusion, AcStartupEpisode]
):
    """提供开机事件人工排除记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化开机事件人工排除数据访问对象。"""
        super().__init__(AcStartupExclusion, episode_model=AcStartupEpisode)


ac_startup_episode_crud = AcStartupEpisodeCrud()
ac_startup_exclusion_crud = AcStartupExclusionCrud()

__all__ = [
    "AcStartupEpisodeCrud",
    "AcStartupExclusionCrud",
    "EpisodePage",
    "ac_startup_episode_crud",
    "ac_startup_exclusion_crud",
]
