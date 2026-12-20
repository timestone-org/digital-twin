"""提供开机事件与人工排除记录的数据访问能力。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import and_, delete, false, func, not_, or_, select, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from lib.db import CrudBase
from lib.utils.ids import uuid7
from platform_server.apps.hvac.models import (
    AcStartupEpisode,
    AcStartupExclusion,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.startup_assessment import ColdStartAssessment
from platform_server.apps.hvac.startups import (
    OUTCOME_UNASSESSED,
    OUTCOME_USABLE,
)


@dataclass(frozen=True)
class EpisodePage:
    """描述开机事件分页查询的过滤条件与翻页锚点。"""

    limit: int
    before: datetime | None = None
    outcome: str | None = None
    running_set: tuple[str, ...] | None = None


class AcStartupEpisodeCrud(CrudBase[AcStartupEpisode]):
    """提供开机事件记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化开机事件数据访问对象。"""
        super().__init__(AcStartupEpisode)

    async def upsert_many(
        self, session: AsyncSession, episodes: Sequence[AcStartupEpisode]
    ) -> None:
        """按批次与起始时刻幂等写入一批开机事件。

        Args: session, episodes。
        """
        if not episodes:
            return
        statement = insert(AcStartupEpisode).values(
            [_episode_values(episode) for episode in episodes]
        )
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=[
                    AcStartupEpisode.batch_id,
                    AcStartupEpisode.started_at,
                ],
                set_={
                    "room_id": statement.excluded.room_id,
                    "running_set": statement.excluded.running_set,
                    "complied_at": statement.excluded.complied_at,
                    "duration_minutes": statement.excluded.duration_minutes,
                    "outcome": statement.excluded.outcome,
                    "readings": statement.excluded.readings,
                    "idle_minutes": statement.excluded.idle_minutes,
                    "updated_at": func.now(),
                },
            )
        )

    async def replace_window(
        self,
        session: AsyncSession,
        *,
        batch_id: uuid.UUID,
        window: TimeWindow,
        episodes: Sequence[AcStartupEpisode],
    ) -> int:
        """整窗替换指定批次在时间窗口内的开机事件并返回删除条数。

        Args: session, batch_id, window, episodes。
        """
        stale = await session.execute(
            delete(AcStartupEpisode)
            .where(
                AcStartupEpisode.batch_id == batch_id,
                AcStartupEpisode.started_at >= window.start,
                AcStartupEpisode.started_at < window.end,
            )
            .returning(AcStartupEpisode.id)
        )
        found = list(stale.scalars().all())
        await session.flush()
        session.add_all(episodes)
        await session.flush()
        return len(found)

    async def count_by_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> int:
        """统计指定批次下的开机事件总数。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(func.count())
            .select_from(AcStartupEpisode)
            .where(AcStartupEpisode.batch_id == batch_id)
        )
        return int(result.scalar_one())

    async def list_by_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> list[AcStartupEpisode]:
        """按起始时刻升序查询指定批次的全部开机事件。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(AcStartupEpisode)
            .where(AcStartupEpisode.batch_id == batch_id)
            .order_by(AcStartupEpisode.started_at.asc())
        )
        return list(result.scalars().all())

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
        statement = select(AcStartupEpisode).where(
            AcStartupEpisode.batch_id == batch_id
        )
        if window.outcome is not None:
            statement = statement.where(
                _matches_outcome(window.outcome, assessment)
            )
        if window.running_set is not None:
            statement = statement.where(
                AcStartupEpisode.running_set == list(window.running_set)
            )
        if window.before is not None:
            statement = statement.where(
                AcStartupEpisode.started_at < window.before
            )
        result = await session.execute(
            statement.order_by(AcStartupEpisode.started_at.desc()).limit(
                window.limit + 1
            )
        )
        return list(result.scalars().all())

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
        rows = await session.execute(
            select(AcStartupEpisode.running_set, func.count())
            .where(
                AcStartupEpisode.batch_id == batch_id,
                _matches_outcome(OUTCOME_USABLE, assessment),
            )
            .group_by(AcStartupEpisode.running_set)
            .order_by(func.count().desc(), AcStartupEpisode.running_set.asc())
        )
        return [(list(running_set), int(total)) for running_set, total in rows]

    async def count_by_outcome(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> dict[str, int]:
        """统计指定批次内各结果分类的开机事件数量。

        Args: session, batch_id。
        """
        rows = await session.execute(
            select(AcStartupEpisode.outcome, func.count())
            .where(AcStartupEpisode.batch_id == batch_id)
            .group_by(AcStartupEpisode.outcome)
        )
        return {outcome: int(total) for outcome, total in rows.all()}


def _matches_outcome(
    outcome: str, assessment: ColdStartAssessment | None
) -> ColumnElement[bool]:
    """构造按评估结果过滤开机事件的条件。Args: outcome, assessment。"""
    raw = AcStartupEpisode.outcome
    was_usable = raw == OUTCOME_USABLE
    if outcome == OUTCOME_USABLE:
        return and_(was_usable, _assessable(assessment))
    if outcome == OUTCOME_UNASSESSED:
        return or_(
            raw == outcome, and_(was_usable, not_(_assessable(assessment)))
        )
    return raw == outcome


def _assessable(assessment: ColdStartAssessment | None) -> ColumnElement[bool]:
    """构造判断开机时刻是否位于可评估季节范围内的条件。Args: assessment。"""
    if assessment is None or assessment.is_always_assessable:
        return true()
    day = func.to_char(
        func.timezone(assessment.timezone, AcStartupEpisode.started_at), "MM-DD"
    )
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


class AcStartupExclusionCrud(CrudBase[AcStartupExclusion]):
    """提供开机事件人工排除记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化人工排除数据访问对象。"""
        super().__init__(AcStartupExclusion)

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> list[AcStartupExclusion]:
        """按起始时刻升序查询指定房间的全部人工排除记录。

        Args: session, room_id。
        """
        result = await session.execute(
            select(AcStartupExclusion)
            .where(AcStartupExclusion.room_id == room_id)
            .order_by(AcStartupExclusion.started_at.asc())
        )
        return list(result.scalars().all())

    async def upsert(
        self, session: AsyncSession, exclusion: AcStartupExclusion
    ) -> None:
        """按房间与起始时刻覆盖写入一条人工排除记录。

        Args: session, exclusion。
        """
        statement = insert(AcStartupExclusion).values(
            {
                "id": uuid7(),
                "room_id": exclusion.room_id,
                "started_at": exclusion.started_at,
                "reason": exclusion.reason,
                "excluded_by": exclusion.excluded_by,
            }
        )
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=[
                    AcStartupExclusion.room_id,
                    AcStartupExclusion.started_at,
                ],
                set_={
                    "reason": statement.excluded.reason,
                    "excluded_by": statement.excluded.excluded_by,
                    "updated_at": func.now(),
                },
            )
        )

    async def map_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> dict[datetime, AcStartupExclusion]:
        """查询指定房间的人工排除记录并按起始时刻建立映射。

        Args: session, room_id。
        """
        rows = await self.list_by_room(session, room_id)
        return {row.started_at: row for row in rows}

    async def count_unmatched(
        self, session: AsyncSession, *, room_id: uuid.UUID, batch_id: uuid.UUID
    ) -> int:
        """统计指定房间内无法在当前批次找到对应事件的人工排除条数。

        Args: session, room_id, batch_id。
        """
        matched = (
            select(AcStartupEpisode.id)
            .where(
                AcStartupEpisode.batch_id == batch_id,
                AcStartupEpisode.started_at == AcStartupExclusion.started_at,
            )
            .exists()
        )
        result = await session.execute(
            select(func.count())
            .select_from(AcStartupExclusion)
            .where(AcStartupExclusion.room_id == room_id, ~matched)
        )
        return int(result.scalar_one())

    async def find(
        self,
        session: AsyncSession,
        *,
        room_id: uuid.UUID,
        started_at: datetime,
    ) -> AcStartupExclusion | None:
        """按房间与起始时刻查询单条人工排除记录。

        Args: session, room_id, started_at。
        """
        result = await session.execute(
            select(AcStartupExclusion).where(
                AcStartupExclusion.room_id == room_id,
                AcStartupExclusion.started_at == started_at,
            )
        )
        return result.scalar_one_or_none()

    async def delete_by_key(
        self, session: AsyncSession, room_id: uuid.UUID, started_at: datetime
    ) -> int:
        """按房间与起始时刻删除人工排除记录并返回删除条数。

        Args: session, room_id, started_at。
        """
        rows = await session.execute(
            delete(AcStartupExclusion)
            .where(
                AcStartupExclusion.room_id == room_id,
                AcStartupExclusion.started_at == started_at,
            )
            .returning(AcStartupExclusion.id)
        )
        return len(rows.scalars().all())


def _episode_values(episode: AcStartupEpisode) -> dict[str, object]:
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
    }


ac_startup_episode_crud = AcStartupEpisodeCrud()
ac_startup_exclusion_crud = AcStartupExclusionCrud()
