"""提供开关机事件批次、分片、事件与人工排除的通用数据访问基类。"""

import uuid
from abc import ABC, abstractmethod
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Select, delete, exists, func, select, update
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute
from sqlalchemy.sql.elements import ColumnElement

from lib.db import (
    CrudBase,
    delete_matching,
    dialect_name_of,
    update_matching,
    upsert_do_nothing,
    upsert_do_update,
    utc_now,
)
from lib.utils.ids import uuid7
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownEpisode,
    AcShutdownExclusion,
    AcShutdownShard,
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupExclusion,
    AcStartupShard,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_RUNNING,
    SHARD_STATUS_PENDING,
)


@dataclass(frozen=True)
class EpisodePage:
    """描述开关机事件分页查询的过滤条件与翻页锚点。"""

    limit: int
    before: datetime | None = None
    outcome: str | None = None
    running_set: tuple[str, ...] | None = None
    prediction_source: str | None = None
    model_version_id: uuid.UUID | None = None
    started_at_gte: datetime | None = None
    started_at_lt: datetime | None = None
    should_include_excluded: bool = True
    has_prediction: bool | None = None


class EpisodeBatchCrudBase[BatchT: AcStartupBatch | AcShutdownBatch](
    CrudBase[BatchT]
):
    """提供开关机事件抽取批次记录的通用数据访问能力。"""

    def __init__(self, model: type[BatchT]) -> None:
        """初始化抽取批次数据访问对象。

        Args: model。
        """
        super().__init__(model)

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID, *, limit: int
    ) -> list[BatchT]:
        """按创建时间倒序查询指定房间最近的抽取批次。

        Args: session, room_id, limit。
        """
        result = await session.execute(
            select(self.model)
            .where(self.model.room_id == room_id)
            .order_by(self.model.created_at.desc(), self.model.id.desc())
            .limit(limit)
        )
        return list(result.scalars().all())

    async def lock(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> BatchT | None:
        """查询并锁定指定抽取批次记录至当前事务结束。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(self.model)
            .where(self.model.id == batch_id)
            .with_for_update()
        )
        return result.scalar_one_or_none()

    async def find_current(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> BatchT | None:
        """查询指定房间的当前批次，不存在时返回 None。

        Args: session, room_id, should_lock（是否锁定记录）。
        """
        statement = select(self.model).where(
            self.model.room_id == room_id,
            self.model.is_current.is_(True),
        )
        if should_lock:
            statement = statement.with_for_update()
        result = await session.execute(statement)
        return result.scalar_one_or_none()

    async def rooms_with_current(
        self, session: AsyncSession
    ) -> list[uuid.UUID]:
        """按房间标识升序查询存在当前批次的全部房间。

        Args: session。
        """
        result = await session.execute(
            select(self.model.room_id)
            .where(self.model.is_current.is_(True))
            .order_by(self.model.room_id.asc())
        )
        return list(result.scalars().all())

    async def find_running(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> BatchT | None:
        """查询指定房间正在执行的批次，不存在时返回 None。

        Args: session, room_id。
        """
        result = await session.execute(
            select(self.model)
            .where(
                self.model.room_id == room_id,
                self.model.status == BATCH_STATUS_RUNNING,
            )
            .limit(1)
        )
        return result.scalars().first()

    async def promote_current(
        self, session: AsyncSession, batch: BatchT
    ) -> None:
        """将指定批次切换为所在房间的当前批次。

        Args: session, batch。
        """
        await session.flush()
        await session.execute(
            update(self.model)
            .where(
                self.model.room_id == batch.room_id,
                self.model.id != batch.id,
                self.model.is_current.is_(True),
            )
            .values(is_current=False, updated_at=utc_now())
        )
        batch.is_current = True
        await session.flush()

    async def prune(
        self, session: AsyncSession, room_id: uuid.UUID, *, keep: int
    ) -> list[uuid.UUID]:
        """仅保留指定房间最近的若干批次并返回被删除的批次标识。

        Args: session, room_id, keep。
        """
        keep_ids = list(
            await session.scalars(
                select(self.model.id)
                .where(self.model.room_id == room_id)
                .order_by(self.model.created_at.desc(), self.model.id.desc())
                .limit(keep)
            )
        )
        statement = select(self.model.id).where(
            self.model.room_id == room_id,
            self.model.is_current.is_(False),
        )
        if keep_ids:
            statement = statement.where(self.model.id.not_in(keep_ids))
        doomed = await session.execute(statement)
        batch_ids = list(doomed.scalars().all())
        if batch_ids:
            await session.execute(
                delete(self.model).where(self.model.id.in_(batch_ids))
            )
        return batch_ids


class EpisodeShardCrudBase[ShardT: AcStartupShard | AcShutdownShard](
    CrudBase[ShardT]
):
    """提供开关机事件抽取分片记录的通用数据访问能力。"""

    def __init__(self, model: type[ShardT]) -> None:
        """初始化抽取分片数据访问对象。

        Args: model。
        """
        super().__init__(model)

    async def seed(
        self, session: AsyncSession, batch_id: uuid.UUID, months: Sequence[str]
    ) -> None:
        """为指定批次登记初始待执行分片。

        Args: session, batch_id, months。
        """
        if not months:
            return
        await upsert_do_nothing(
            session,
            self.model,
            [
                {
                    "id": uuid7(),
                    "batch_id": batch_id,
                    "month": month,
                    "status": SHARD_STATUS_PENDING,
                }
                for month in months
            ],
            index_elements=[self.model.batch_id, self.model.month],
        )

    async def settle_pending(
        self,
        session: AsyncSession,
        shard: ShardT,
        *,
        status: str,
        error: str | None = None,
    ) -> bool:
        """仅结算待执行状态的分片。Args: session, shard, status, error。"""
        updated = await update_matching(
            session,
            self.model,
            (
                self.model.batch_id == shard.batch_id,
                self.model.month == shard.month,
                self.model.status == SHARD_STATUS_PENDING,
            ),
            {"status": status, "error": error, "updated_at": utc_now()},
        )
        return updated > 0

    async def count_by_status(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> dict[str, int]:
        """统计指定批次下各状态的分片数量。

        Args: session, batch_id。
        """
        rows = await session.execute(
            select(self.model.status, func.count())
            .where(self.model.batch_id == batch_id)
            .group_by(self.model.status)
        )
        return {status: int(total) for status, total in rows.all()}

    async def count_by_status_many(
        self, session: AsyncSession, batch_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, dict[str, int]]:
        """批量统计多个批次下各状态的分片数量。

        Args: session, batch_ids。
        """
        unique_ids = list(dict.fromkeys(batch_ids))
        if not unique_ids:
            return {}
        rows = await session.execute(
            select(
                self.model.batch_id,
                self.model.status,
                func.count(),
            )
            .where(self.model.batch_id.in_(unique_ids))
            .group_by(self.model.batch_id, self.model.status)
        )
        counts: dict[uuid.UUID, dict[str, int]] = {
            batch_id: {} for batch_id in unique_ids
        }
        for batch_id, status, total in rows.all():
            counts.setdefault(batch_id, {})[status] = int(total)
        return counts


class EpisodeCrudBase[
    EpisodeT: AcStartupEpisode | AcShutdownEpisode,
    ExclusionT: AcStartupExclusion | AcShutdownExclusion,
](CrudBase[EpisodeT], ABC):
    """提供开关机事件记录的通用数据访问能力。"""

    def __init__(
        self,
        model: type[EpisodeT],
        *,
        exclusion_model: type[ExclusionT],
        predicted_column: InstrumentedAttribute[float | None],
        usable_outcome: str,
        upsert_update_columns: tuple[str, ...],
    ) -> None:
        """初始化事件记录数据访问对象。

        Args: model, exclusion_model, predicted_column, usable_outcome,
            upsert_update_columns。
        """
        super().__init__(model)
        self._exclusion_model = exclusion_model
        self._predicted_column = predicted_column
        self._usable_outcome = usable_outcome
        self._upsert_update_columns = upsert_update_columns

    @abstractmethod
    def _episode_values(self, episode: EpisodeT) -> dict[str, object]:
        """将单条事件实体转换为批量写入所需的字段映射。

        Args: episode。
        """

    async def upsert_many(
        self, session: AsyncSession, episodes: Sequence[EpisodeT]
    ) -> None:
        """按批次与起始时刻幂等写入一批事件记录。

        Args: session, episodes。
        """
        if not episodes:
            return
        rows = [self._episode_values(episode) for episode in episodes]
        if dialect_name_of(session) == "postgresql":
            statement = pg_insert(self.model).values(rows)
            pg_updates: dict[str, object] = {
                name: statement.excluded[name]
                for name in self._upsert_update_columns
            }
            pg_updates["updated_at"] = utc_now()
            await session.execute(
                statement.on_conflict_do_update(
                    index_elements=[
                        self.model.batch_id,
                        self.model.started_at,
                    ],
                    set_=pg_updates,
                )
            )
            return
        mysql_stmt = mysql_dialect.insert(self.model).values(rows)
        mysql_updates: list[tuple[str, object]] = [
            (name, mysql_stmt.inserted[name])
            for name in self._upsert_update_columns
        ]
        mysql_updates.append(("updated_at", utc_now()))
        await session.execute(mysql_stmt.on_duplicate_key_update(mysql_updates))

    async def replace_window(
        self,
        session: AsyncSession,
        *,
        batch_id: uuid.UUID,
        window: TimeWindow,
        episodes: Sequence[EpisodeT],
    ) -> int:
        """整窗替换指定批次在时间窗口内的事件并返回删除条数。

        Args: session, batch_id, window, episodes。
        """
        removed = await delete_matching(
            session,
            self.model,
            (
                self.model.batch_id == batch_id,
                self.model.started_at >= window.start,
                self.model.started_at < window.end,
            ),
        )
        await session.flush()
        session.add_all(episodes)
        await session.flush()
        return removed

    async def count_by_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> int:
        """统计指定批次下的事件总数。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(func.count())
            .select_from(self.model)
            .where(self.model.batch_id == batch_id)
        )
        return int(result.scalar_one())

    async def list_by_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> list[EpisodeT]:
        """按起始时刻升序查询指定批次的全部事件。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(self.model)
            .where(self.model.batch_id == batch_id)
            .order_by(self.model.started_at.asc())
        )
        return list(result.scalars().all())

    async def page_by_batch(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        window: EpisodePage,
    ) -> list[EpisodeT]:
        """按过滤条件与起始时刻倒序分页查询批次事件。

        Args: session, batch_id, window。
        """
        outcome_clause = (
            self.model.outcome == window.outcome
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
    ) -> list[EpisodeT]:
        """按过滤条件升序查询批次内事件。

        Args: session, batch_id, filters。
        """
        outcome_clause = (
            self.model.outcome == filters.outcome
            if filters.outcome is not None
            else None
        )
        return await self._list_filtered(
            session,
            batch_id,
            filters=filters,
            outcome_clause=outcome_clause,
        )

    async def count_missing_predictions(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> int:
        """统计指定批次内尚未写入预测值的事件数。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(func.count())
            .select_from(self.model)
            .where(
                self.model.batch_id == batch_id,
                self._predicted_column.is_(None),
            )
        )
        return int(result.scalar_one())

    async def coverage(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> list[tuple[list[str], int]]:
        """按可用样本量倒序统计指定批次内各运行组合的覆盖数。

        Args: session, batch_id。
        """
        return await self._coverage_matching(
            session,
            batch_id,
            outcome_clause=self.model.outcome == self._usable_outcome,
        )

    async def count_by_outcome(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> dict[str, int]:
        """统计指定批次内各结果分类的事件数量。

        Args: session, batch_id。
        """
        rows = await session.execute(
            select(self.model.outcome, func.count())
            .where(self.model.batch_id == batch_id)
            .group_by(self.model.outcome)
        )
        return {outcome: int(total) for outcome, total in rows.all()}

    async def _page_filtered(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        window: EpisodePage,
        outcome_clause: ColumnElement[bool] | None,
    ) -> list[EpisodeT]:
        """按指定结果条件与翻页游标倒序读取一页事件。

        Args: session, batch_id, window, outcome_clause。
        """
        statement = self._filtered_select(
            batch_id, window, outcome_clause=outcome_clause
        )
        if window.before is not None:
            statement = statement.where(self.model.started_at < window.before)
        result = await session.execute(
            statement.order_by(self.model.started_at.desc()).limit(
                window.limit + 1
            )
        )
        return list(result.scalars().all())

    async def _list_filtered(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        filters: EpisodePage,
        outcome_clause: ColumnElement[bool] | None,
    ) -> list[EpisodeT]:
        """按指定结果条件升序读取满足筛选的批次事件。

        Args: session, batch_id, filters, outcome_clause。
        """
        statement = self._filtered_select(
            batch_id, filters, outcome_clause=outcome_clause
        )
        result = await session.execute(
            statement.order_by(self.model.started_at.asc())
        )
        return list(result.scalars().all())

    async def _coverage_matching(
        self,
        session: AsyncSession,
        batch_id: uuid.UUID,
        *,
        outcome_clause: ColumnElement[bool],
    ) -> list[tuple[list[str], int]]:
        """按指定可用条件统计各运行组合的覆盖样本数。

        Args: session, batch_id, outcome_clause。
        """
        rows = await session.execute(
            select(self.model.running_set, func.count())
            .where(self.model.batch_id == batch_id, outcome_clause)
            .group_by(self.model.running_set)
            .order_by(func.count().desc(), self.model.running_set.asc())
        )
        return [(list(running_set), int(total)) for running_set, total in rows]

    def _filtered_select(
        self,
        batch_id: uuid.UUID,
        window: EpisodePage,
        *,
        outcome_clause: ColumnElement[bool] | None,
    ) -> Select[tuple[EpisodeT]]:
        """按结果、运行组合、预测与排除条件拼接批次事件查询。

        Args: batch_id, window, outcome_clause。
        """
        statement = select(self.model).where(self.model.batch_id == batch_id)
        if outcome_clause is not None:
            statement = statement.where(outcome_clause)
        if window.running_set is not None:
            statement = statement.where(
                self.model.running_set == list(window.running_set)
            )
        statement = self._apply_prediction_filters(statement, window)
        if not window.should_include_excluded:
            statement = statement.where(~self._is_excluded_episode())
        return statement

    def _apply_prediction_filters(
        self, statement: Select[tuple[EpisodeT]], window: EpisodePage
    ) -> Select[tuple[EpisodeT]]:
        """拼接预测来源、版本、时间窗与预测存在性过滤条件。

        Args: statement, window。
        """
        if window.prediction_source is not None:
            statement = statement.where(
                self.model.prediction_source == window.prediction_source
            )
        if window.model_version_id is not None:
            statement = statement.where(
                self.model.predicted_model_version_id == window.model_version_id
            )
        if window.started_at_gte is not None:
            statement = statement.where(
                self.model.started_at >= window.started_at_gte
            )
        if window.started_at_lt is not None:
            statement = statement.where(
                self.model.started_at < window.started_at_lt
            )
        if window.has_prediction is True:
            statement = statement.where(self._predicted_column.is_not(None))
        elif window.has_prediction is False:
            statement = statement.where(self._predicted_column.is_(None))
        return statement

    def _is_excluded_episode(self) -> ColumnElement[bool]:
        """构造判断事件是否存在对应人工排除记录的子查询条件。"""
        return exists(
            select(self._exclusion_model.id).where(
                self._exclusion_model.room_id == self.model.room_id,
                self._exclusion_model.started_at == self.model.started_at,
            )
        )


class EpisodeExclusionCrudBase[
    ExclusionT: AcStartupExclusion | AcShutdownExclusion,
    EpisodeT: AcStartupEpisode | AcShutdownEpisode,
](CrudBase[ExclusionT]):
    """提供开关机事件人工排除记录的通用数据访问能力。"""

    def __init__(
        self,
        model: type[ExclusionT],
        *,
        episode_model: type[EpisodeT],
    ) -> None:
        """初始化人工排除数据访问对象。

        Args: model, episode_model。
        """
        super().__init__(model)
        self._episode_model = episode_model

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> list[ExclusionT]:
        """按起始时刻升序查询指定房间的全部人工排除记录。

        Args: session, room_id。
        """
        result = await session.execute(
            select(self.model)
            .where(self.model.room_id == room_id)
            .order_by(self.model.started_at.asc())
        )
        return list(result.scalars().all())

    async def upsert(
        self, session: AsyncSession, exclusion: ExclusionT
    ) -> None:
        """按房间与起始时刻覆盖写入一条人工排除记录。

        Args: session, exclusion。
        """
        await upsert_do_update(
            session,
            self.model,
            {
                "id": uuid7(),
                "room_id": exclusion.room_id,
                "started_at": exclusion.started_at,
                "reason": exclusion.reason,
                "excluded_by": exclusion.excluded_by,
            },
            index_elements=[self.model.room_id, self.model.started_at],
            set_={
                "reason": exclusion.reason,
                "excluded_by": exclusion.excluded_by,
                "updated_at": utc_now(),
            },
        )

    async def map_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> dict[datetime, ExclusionT]:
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
            select(self._episode_model.id)
            .where(
                self._episode_model.batch_id == batch_id,
                self._episode_model.started_at == self.model.started_at,
            )
            .exists()
        )
        result = await session.execute(
            select(func.count())
            .select_from(self.model)
            .where(self.model.room_id == room_id, ~matched)
        )
        return int(result.scalar_one())

    async def find(
        self,
        session: AsyncSession,
        *,
        room_id: uuid.UUID,
        started_at: datetime,
    ) -> ExclusionT | None:
        """按房间与起始时刻查询单条人工排除记录。

        Args: session, room_id, started_at。
        """
        result = await session.execute(
            select(self.model).where(
                self.model.room_id == room_id,
                self.model.started_at == started_at,
            )
        )
        return result.scalar_one_or_none()

    async def delete_by_key(
        self, session: AsyncSession, room_id: uuid.UUID, started_at: datetime
    ) -> int:
        """按房间与起始时刻删除人工排除记录并返回删除条数。

        Args: session, room_id, started_at。
        """
        return await delete_matching(
            session,
            self.model,
            (
                self.model.room_id == room_id,
                self.model.started_at == started_at,
            ),
        )
