"""关机事件与人工排除的数据访问。批次与分片在 `ac_shutdown.py`。"""

import uuid
from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import Select, exists, func, select
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from lib.db import (
    CrudBase,
    delete_matching,
    dialect_name_of,
    upsert_do_update,
    utc_now,
)
from lib.utils.ids import uuid7
from platform_server.apps.hvac.crud.ac_startup_events import EpisodePage
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownExclusion,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE


class AcShutdownEpisodeCrud(CrudBase[AcShutdownEpisode]):
    """`hvac_ac_shutdown_episodes` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(AcShutdownEpisode)

    async def upsert_many(
        self, session: AsyncSession, episodes: Sequence[AcShutdownEpisode]
    ) -> None:
        """按自然键 `(batch_id, started_at)` 幂等写入关机事件。

        Args: session, episodes。
        """
        if not episodes:
            return
        rows = [_episode_values(episode) for episode in episodes]
        if dialect_name_of(session) == "postgresql":
            statement = insert(AcShutdownEpisode).values(rows)
            await session.execute(
                statement.on_conflict_do_update(
                    index_elements=[
                        AcShutdownEpisode.batch_id,
                        AcShutdownEpisode.started_at,
                    ],
                    set_={
                        "room_id": statement.excluded.room_id,
                        "running_set": statement.excluded.running_set,
                        "lost_at": statement.excluded.lost_at,
                        "loss_minutes": statement.excluded.loss_minutes,
                        "hold_minutes": statement.excluded.hold_minutes,
                        "outcome": statement.excluded.outcome,
                        "readings": statement.excluded.readings,
                        "temp_slope_5m": statement.excluded.temp_slope_5m,
                        "humidity_slope_5m": (
                            statement.excluded.humidity_slope_5m
                        ),
                        "predicted_loss_minutes": (
                            statement.excluded.predicted_loss_minutes
                        ),
                        "predicted_model_id": (
                            statement.excluded.predicted_model_id
                        ),
                        "predicted_model_version_id": (
                            statement.excluded.predicted_model_version_id
                        ),
                        "prediction_source": (
                            statement.excluded.prediction_source
                        ),
                        "updated_at": utc_now(),
                    },
                )
            )
            return
        mysql_stmt = mysql_dialect.insert(AcShutdownEpisode).values(rows)
        await session.execute(
            mysql_stmt.on_duplicate_key_update(
                room_id=mysql_stmt.inserted.room_id,
                running_set=mysql_stmt.inserted.running_set,
                lost_at=mysql_stmt.inserted.lost_at,
                loss_minutes=mysql_stmt.inserted.loss_minutes,
                hold_minutes=mysql_stmt.inserted.hold_minutes,
                outcome=mysql_stmt.inserted.outcome,
                readings=mysql_stmt.inserted.readings,
                temp_slope_5m=mysql_stmt.inserted.temp_slope_5m,
                humidity_slope_5m=mysql_stmt.inserted.humidity_slope_5m,
                predicted_loss_minutes=(
                    mysql_stmt.inserted.predicted_loss_minutes
                ),
                predicted_model_id=mysql_stmt.inserted.predicted_model_id,
                predicted_model_version_id=(
                    mysql_stmt.inserted.predicted_model_version_id
                ),
                prediction_source=mysql_stmt.inserted.prediction_source,
                updated_at=utc_now(),
            )
        )

    async def replace_window(
        self,
        session: AsyncSession,
        *,
        batch_id: uuid.UUID,
        window: TimeWindow,
        episodes: Sequence[AcShutdownEpisode],
    ) -> int:
        """整窗替换 `[window.start, window.end)` 内的关机事件。

        Args: session, batch_id, window, episodes。
        """
        removed = await delete_matching(
            session,
            AcShutdownEpisode,
            (
                AcShutdownEpisode.batch_id == batch_id,
                AcShutdownEpisode.started_at >= window.start,
                AcShutdownEpisode.started_at < window.end,
            ),
        )
        await session.flush()
        session.add_all(episodes)
        await session.flush()
        return removed

    async def count_by_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> int:
        """统计一个批次内的关机事件总数。Args: session, batch_id。"""
        result = await session.execute(
            select(func.count())
            .select_from(AcShutdownEpisode)
            .where(AcShutdownEpisode.batch_id == batch_id)
        )
        return int(result.scalar_one())

    async def list_by_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> list[AcShutdownEpisode]:
        """按起始时刻升序读取批次内全部关机事件。Args: session, batch_id。"""
        result = await session.execute(
            select(AcShutdownEpisode)
            .where(AcShutdownEpisode.batch_id == batch_id)
            .order_by(AcShutdownEpisode.started_at.asc())
        )
        return list(result.scalars().all())

    async def page_by_batch(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        window: EpisodePage,
    ) -> list[AcShutdownEpisode]:
        """按过滤条件和游标读取一页关机事件（最新在前，多取 1 条判下一页）。

        Args: session, batch_id, window。
        """
        statement = _filtered_episodes(batch_id, window)
        if window.before is not None:
            statement = statement.where(
                AcShutdownEpisode.started_at < window.before
            )
        result = await session.execute(
            statement.order_by(AcShutdownEpisode.started_at.desc()).limit(
                window.limit + 1
            )
        )
        return list(result.scalars().all())

    async def list_filtered_by_batch(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        filters: EpisodePage,
    ) -> list[AcShutdownEpisode]:
        """按过滤条件升序读取批次内关机事件。

        Args: session, batch_id, filters。
        """
        statement = _filtered_episodes(batch_id, filters)
        result = await session.execute(
            statement.order_by(AcShutdownEpisode.started_at.asc())
        )
        return list(result.scalars().all())

    async def count_missing_predictions(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> int:
        """统计批次内尚未写入预测值的关机事件数。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(func.count())
            .select_from(AcShutdownEpisode)
            .where(
                AcShutdownEpisode.batch_id == batch_id,
                AcShutdownEpisode.predicted_loss_minutes.is_(None),
            )
        )
        return int(result.scalar_one())

    async def coverage(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> list[tuple[list[str], int]]:
        """统计各关机前运行组合的可用事件数，多者在前。

        Args: session, batch_id。
        """
        rows = await session.execute(
            select(AcShutdownEpisode.running_set, func.count())
            .where(
                AcShutdownEpisode.batch_id == batch_id,
                AcShutdownEpisode.outcome == SHUTDOWN_OUTCOME_USABLE,
            )
            .group_by(AcShutdownEpisode.running_set)
            .order_by(func.count().desc(), AcShutdownEpisode.running_set.asc())
        )
        return [(list(running_set), int(total)) for running_set, total in rows]

    async def count_by_outcome(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> dict[str, int]:
        """统计批次内各类关机结果的条数。Args: session, batch_id。"""
        rows = await session.execute(
            select(AcShutdownEpisode.outcome, func.count())
            .where(AcShutdownEpisode.batch_id == batch_id)
            .group_by(AcShutdownEpisode.outcome)
        )
        return {outcome: int(total) for outcome, total in rows.all()}


def _filtered_episodes(
    batch_id: uuid.UUID, window: EpisodePage
) -> Select[tuple[AcShutdownEpisode]]:
    statement = select(AcShutdownEpisode).where(
        AcShutdownEpisode.batch_id == batch_id
    )
    if window.outcome is not None:
        statement = statement.where(AcShutdownEpisode.outcome == window.outcome)
    if window.running_set is not None:
        statement = statement.where(
            AcShutdownEpisode.running_set == list(window.running_set)
        )
    statement = _apply_prediction_filters(statement, window)
    if not window.should_include_excluded:
        statement = statement.where(~_is_excluded_episode())
    return statement


def _apply_prediction_filters(
    statement: Select[tuple[AcShutdownEpisode]], window: EpisodePage
) -> Select[tuple[AcShutdownEpisode]]:
    if window.prediction_source is not None:
        statement = statement.where(
            AcShutdownEpisode.prediction_source == window.prediction_source
        )
    if window.model_version_id is not None:
        statement = statement.where(
            AcShutdownEpisode.predicted_model_version_id
            == window.model_version_id
        )
    if window.started_at_gte is not None:
        statement = statement.where(
            AcShutdownEpisode.started_at >= window.started_at_gte
        )
    if window.started_at_lt is not None:
        statement = statement.where(
            AcShutdownEpisode.started_at < window.started_at_lt
        )
    if window.has_prediction is True:
        statement = statement.where(
            AcShutdownEpisode.predicted_loss_minutes.is_not(None)
        )
    elif window.has_prediction is False:
        statement = statement.where(
            AcShutdownEpisode.predicted_loss_minutes.is_(None)
        )
    return statement


def _is_excluded_episode() -> ColumnElement[bool]:
    return exists(
        select(AcShutdownExclusion.id).where(
            AcShutdownExclusion.room_id == AcShutdownEpisode.room_id,
            AcShutdownExclusion.started_at == AcShutdownEpisode.started_at,
        )
    )


class AcShutdownExclusionCrud(CrudBase[AcShutdownExclusion]):
    """`hvac_ac_shutdown_exclusions` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(AcShutdownExclusion)

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> list[AcShutdownExclusion]:
        """按起始时刻升序列出房间全部关机人工排除。Args: session, room_id。"""
        result = await session.execute(
            select(AcShutdownExclusion)
            .where(AcShutdownExclusion.room_id == room_id)
            .order_by(AcShutdownExclusion.started_at.asc())
        )
        return list(result.scalars().all())

    async def upsert(
        self, session: AsyncSession, exclusion: AcShutdownExclusion
    ) -> None:
        """按自然键 `(room_id, started_at)` 覆盖写入人工排除。

        Args: session, exclusion。
        """
        await upsert_do_update(
            session,
            AcShutdownExclusion,
            {
                "id": uuid7(),
                "room_id": exclusion.room_id,
                "started_at": exclusion.started_at,
                "reason": exclusion.reason,
                "excluded_by": exclusion.excluded_by,
            },
            index_elements=[
                AcShutdownExclusion.room_id,
                AcShutdownExclusion.started_at,
            ],
            set_={
                "reason": exclusion.reason,
                "excluded_by": exclusion.excluded_by,
                "updated_at": utc_now(),
            },
        )

    async def map_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> dict[datetime, AcShutdownExclusion]:
        """把房间关机排除按起始时刻索引，避免列表页 N+1。

        Args: session, room_id。
        """
        rows = await self.list_by_room(session, room_id)
        return {row.started_at: row for row in rows}

    async def count_unmatched(
        self, session: AsyncSession, *, room_id: uuid.UUID, batch_id: uuid.UUID
    ) -> int:
        """统计批次内找不到匹配关机事件的人工排除条数。

        Args: session, room_id, batch_id。
        """
        matched = (
            select(AcShutdownEpisode.id)
            .where(
                AcShutdownEpisode.batch_id == batch_id,
                AcShutdownEpisode.started_at == AcShutdownExclusion.started_at,
            )
            .exists()
        )
        result = await session.execute(
            select(func.count())
            .select_from(AcShutdownExclusion)
            .where(AcShutdownExclusion.room_id == room_id, ~matched)
        )
        return int(result.scalar_one())

    async def find(
        self,
        session: AsyncSession,
        *,
        room_id: uuid.UUID,
        started_at: datetime,
    ) -> AcShutdownExclusion | None:
        """按自然键读取单条关机排除。Args: session, room_id, started_at。"""
        result = await session.execute(
            select(AcShutdownExclusion).where(
                AcShutdownExclusion.room_id == room_id,
                AcShutdownExclusion.started_at == started_at,
            )
        )
        return result.scalar_one_or_none()

    async def delete_by_key(
        self, session: AsyncSession, room_id: uuid.UUID, started_at: datetime
    ) -> int:
        """按自然键删除关机排除并返回删除行数。

        Args: session, room_id, started_at。
        """
        return await delete_matching(
            session,
            AcShutdownExclusion,
            (
                AcShutdownExclusion.room_id == room_id,
                AcShutdownExclusion.started_at == started_at,
            ),
        )


def _episode_values(episode: AcShutdownEpisode) -> dict[str, object]:
    return {
        "id": uuid7(),
        "batch_id": episode.batch_id,
        "room_id": episode.room_id,
        "started_at": episode.started_at,
        "running_set": list(episode.running_set),
        "lost_at": episode.lost_at,
        "loss_minutes": episode.loss_minutes,
        "hold_minutes": episode.hold_minutes,
        "outcome": episode.outcome,
        "readings": dict(episode.readings),
        "temp_slope_5m": episode.temp_slope_5m,
        "humidity_slope_5m": episode.humidity_slope_5m,
        "predicted_loss_minutes": episode.predicted_loss_minutes,
        "predicted_model_id": episode.predicted_model_id,
        "predicted_model_version_id": episode.predicted_model_version_id,
        "prediction_source": episode.prediction_source,
    }


ac_shutdown_episode_crud = AcShutdownEpisodeCrud()
ac_shutdown_exclusion_crud = AcShutdownExclusionCrud()
