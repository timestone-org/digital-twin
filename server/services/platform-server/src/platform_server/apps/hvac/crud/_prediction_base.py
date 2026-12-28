"""提供开关机预测留存、房间模型时间线与历史预测补全任务的通用数据访问基类。"""

import uuid
from abc import ABC, abstractmethod
from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import case, or_, select
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from lib.db import (
    CrudBase,
    acquire_tx_locks,
    dialect_name_of,
    insert_if_absent,
    update_matching,
    utc_now,
)
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
    AcStartupEpisode,
    AcStartupPrediction,
    AcStartupPredictionBackfill,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_RUNNING,
    PREDICTION_SOURCE_RECORDED,
)

type PredictionKey = tuple[datetime, tuple[str, ...]]


class EpisodePredictionCrudBase[
    PredictionT: AcStartupPrediction | AcShutdownPrediction
](CrudBase[PredictionT], ABC):
    """提供开关机预测留存记录的通用数据访问能力。"""

    def __init__(
        self,
        model: type[PredictionT],
        *,
        predicted_column_name: str,
        predicted_column: InstrumentedAttribute[float],
        lock_key_prefix: str,
    ) -> None:
        """初始化预测留存数据访问对象。

        Args: model, predicted_column_name, predicted_column, lock_key_prefix。
        """
        super().__init__(model)
        self._predicted_column_name = predicted_column_name
        self._predicted_column = predicted_column
        self._lock_key_prefix = lock_key_prefix

    @abstractmethod
    def _predicted_minutes(self, prediction: PredictionT) -> float:
        """读取单条预测实体对应的预测分钟数值。

        Args: prediction。
        """

    async def map_by_room_moments(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        moments: Sequence[datetime],
    ) -> dict[PredictionKey, PredictionT]:
        """按房间和起始时刻批量加载持久留存的预测记录。

        Args: session, room_id, moments。
        """
        if not moments:
            return {}
        rows = await session.scalars(
            select(self.model).where(
                self.model.room_id == room_id,
                self.model.started_at.in_(list(set(moments))),
            )
        )
        return {
            (row.started_at, tuple(row.running_set)): row for row in rows.all()
        }

    async def upsert_many(
        self,
        session: AsyncSession,
        predictions: Sequence[PredictionT],
    ) -> None:
        """按自然键批量写入留存预测并保护既有 recorded 记录不被覆盖。

        Args: session, predictions。
        """
        if not predictions:
            return
        now = utcnow()
        ordered = sorted(
            predictions,
            key=lambda item: (
                item.room_id,
                item.started_at,
                tuple(item.running_set),
            ),
        )
        dialect = dialect_name_of(session)
        if dialect == "postgresql":
            await self._upsert_many_postgres(session, ordered, now)
            return
        if dialect == "mysql":
            await self._upsert_many_mysql(session, ordered, now)
            return
        await self._upsert_many_fallback(session, ordered, now)

    async def _upsert_many_postgres(
        self,
        session: AsyncSession,
        ordered: Sequence[PredictionT],
        now: datetime,
    ) -> None:
        """使用 PostgreSQL 批量 upsert 写入留存预测并保护 recorded 记录。

        Args: session, ordered, now。
        """
        statement = pg_insert(self.model).values(
            [self._prediction_values(item, now) for item in ordered]
        )
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=[
                    self.model.room_id,
                    self.model.started_at,
                    self.model.running_set,
                ],
                set_={
                    self._predicted_column_name: statement.excluded[
                        self._predicted_column_name
                    ],
                    "predicted_model_id": statement.excluded.predicted_model_id,
                    "predicted_model_version_id": (
                        statement.excluded.predicted_model_version_id
                    ),
                    "prediction_source": statement.excluded.prediction_source,
                    "predicted_at": statement.excluded.predicted_at,
                    "updated_at": now,
                },
                where=(
                    self.model.prediction_source != PREDICTION_SOURCE_RECORDED
                ),
            )
        )

    async def _upsert_many_mysql(
        self,
        session: AsyncSession,
        ordered: Sequence[PredictionT],
        now: datetime,
    ) -> None:
        """使用 MySQL 批量 upsert 写入留存预测并保护 recorded 记录。

        Args: session, ordered, now。
        """
        room_keys = [
            f"{self._lock_key_prefix}:{room_id}"
            for room_id in {item.room_id for item in ordered}
        ]
        await acquire_tx_locks(session, room_keys, schema="platform")
        stmt = mysql_dialect.insert(self.model).values(
            [self._prediction_values(item, now) for item in ordered]
        )
        can_overwrite = (
            self.model.prediction_source != PREDICTION_SOURCE_RECORDED
        )
        columns = (
            (self._predicted_column_name, self._predicted_column),
            ("predicted_model_id", self.model.predicted_model_id),
            (
                "predicted_model_version_id",
                self.model.predicted_model_version_id,
            ),
            ("predicted_at", self.model.predicted_at),
            ("updated_at", self.model.updated_at),
            ("prediction_source", self.model.prediction_source),
        )
        await session.execute(
            stmt.on_duplicate_key_update(
                [
                    (
                        name,
                        case(
                            (can_overwrite, stmt.inserted[name]),
                            else_=column,
                        ),
                    )
                    for name, column in columns
                ]
            )
        )

    async def _upsert_many_fallback(
        self,
        session: AsyncSession,
        ordered: Sequence[PredictionT],
        now: datetime,
    ) -> None:
        """在非 PG/MySQL 方言下逐条执行插入或条件更新并保护 recorded 记录。

        Args: session, ordered, now。
        """
        for item in ordered:
            is_inserted = await insert_if_absent(
                session, self.model, self._prediction_values(item, now)
            )
            if not is_inserted:
                await update_matching(
                    session,
                    self.model,
                    (
                        self.model.room_id == item.room_id,
                        self.model.started_at == item.started_at,
                        self.model.running_set == list(item.running_set),
                        self.model.prediction_source
                        != PREDICTION_SOURCE_RECORDED,
                    ),
                    {
                        self._predicted_column_name: self._predicted_minutes(
                            item
                        ),
                        "predicted_model_id": item.predicted_model_id,
                        "predicted_model_version_id": (
                            item.predicted_model_version_id
                        ),
                        "prediction_source": item.prediction_source,
                        "predicted_at": item.predicted_at,
                        "updated_at": now,
                    },
                )

    def _prediction_values(
        self, item: PredictionT, now: datetime
    ) -> dict[str, object]:
        """构造单条留存预测的批量插入字段映射。

        Args: item, now。
        """
        return {
            "id": uuid7(),
            "room_id": item.room_id,
            "started_at": item.started_at,
            "running_set": list(item.running_set),
            self._predicted_column_name: self._predicted_minutes(item),
            "predicted_model_id": item.predicted_model_id,
            "predicted_model_version_id": item.predicted_model_version_id,
            "prediction_source": item.prediction_source,
            "predicted_at": item.predicted_at,
            "created_at": now,
            "updated_at": now,
        }


class RoomModelHistoryCrudBase[
    HistoryT: RoomStartupModelHistory | RoomShutdownModelHistory
](CrudBase[HistoryT]):
    """提供房间生效模型时间线记录的通用数据访问能力。"""

    def __init__(self, model: type[HistoryT]) -> None:
        """初始化房间生效模型时间线数据访问对象。

        Args: model。
        """
        super().__init__(model)

    async def latest(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> HistoryT | None:
        """查询房间最新一条生效模型时间线记录。

        Args: session, room_id。
        """
        result = await session.execute(
            select(self.model)
            .where(self.model.room_id == room_id)
            .order_by(self.model.effective_at.desc(), self.model.id.desc())
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> list[HistoryT]:
        """按生效时刻升序返回房间完整模型时间线。

        Args: session, room_id。
        """
        result = await session.execute(
            select(self.model)
            .where(self.model.room_id == room_id)
            .order_by(self.model.effective_at.asc(), self.model.id.asc())
        )
        return list(result.scalars().all())

    async def rooms_with_history(self, session: AsyncSession) -> set[uuid.UUID]:
        """查询已有至少一条时间线记录的房间标识集合。

        Args: session。
        """
        rows = await session.scalars(select(self.model.room_id).distinct())
        return set(rows.all())


class PredictionBackfillCrudBase[
    BackfillT: AcStartupPredictionBackfill | AcShutdownPredictionBackfill,
    EpisodeT: AcStartupEpisode | AcShutdownEpisode,
    PredictionT: AcStartupPrediction | AcShutdownPrediction,
](CrudBase[BackfillT], ABC):
    """提供房间历史预测补全任务的通用数据访问能力。"""

    def __init__(
        self,
        model: type[BackfillT],
        *,
        episode_model: type[EpisodeT],
        predicted_column_name: str,
    ) -> None:
        """初始化历史预测补全任务数据访问对象。

        Args: model, episode_model, predicted_column_name。
        """
        super().__init__(model)
        self._episode_model = episode_model
        self._predicted_column_name = predicted_column_name

    @abstractmethod
    def _predicted_minutes(self, prediction: PredictionT) -> float:
        """读取单条预测实体对应的预测分钟数值。

        Args: prediction。
        """

    async def find_active(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> BackfillT | None:
        """查询房间当前在途的预测补全任务。

        Args: session, room_id。
        """
        result = await session.execute(
            select(self.model)
            .where(
                self.model.room_id == room_id,
                self.model.status.in_(
                    (BACKFILL_STATUS_QUEUED, BACKFILL_STATUS_RUNNING)
                ),
            )
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID, *, limit: int = 10
    ) -> list[BackfillT]:
        """按创建时间倒序查询房间最近若干条补全任务。

        Args: session, room_id, limit。
        """
        result = await session.execute(
            select(self.model)
            .where(self.model.room_id == room_id)
            .order_by(self.model.created_at.desc(), self.model.id.desc())
            .limit(limit)
        )
        return list(result.scalars().all())

    async def latest_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> BackfillT | None:
        """查询房间最新一条预测补全任务。

        Args: session, room_id。
        """
        items = await self.list_by_room(session, room_id, limit=1)
        return items[0] if items else None

    async def claim_next(
        self, session: AsyncSession, *, now: datetime, lease_seconds: int
    ) -> BackfillT | None:
        """原子认领一条待执行或租约已过期的补全任务。

        Args: session, now, lease_seconds。
        """
        row = await session.scalar(
            select(self.model)
            .where(
                or_(
                    self.model.status == BACKFILL_STATUS_QUEUED,
                    (self.model.status == BACKFILL_STATUS_RUNNING)
                    & (
                        self.model.lease_until.is_(None)
                        | (self.model.lease_until <= now)
                    ),
                )
            )
            .order_by(self.model.created_at.asc(), self.model.id.asc())
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if row is None:
            return None
        row.status = BACKFILL_STATUS_RUNNING
        row.lease_until = now + timedelta(seconds=lease_seconds)
        await session.flush()
        return row

    async def update_episode_prediction(
        self,
        session: AsyncSession,
        episode_id: uuid.UUID,
        prediction: PredictionT,
    ) -> int:
        """将补全预测写回单条事件行并保护既有 recorded 记录。

        Args: session, episode_id, prediction。
        """
        return await update_matching(
            session,
            self._episode_model,
            (
                self._episode_model.id == episode_id,
                or_(
                    self._episode_model.prediction_source.is_(None),
                    self._episode_model.prediction_source
                    != PREDICTION_SOURCE_RECORDED,
                ),
            ),
            {
                self._predicted_column_name: self._predicted_minutes(
                    prediction
                ),
                "predicted_model_id": prediction.predicted_model_id,
                "predicted_model_version_id": (
                    prediction.predicted_model_version_id
                ),
                "prediction_source": prediction.prediction_source,
                "updated_at": utc_now(),
            },
        )
