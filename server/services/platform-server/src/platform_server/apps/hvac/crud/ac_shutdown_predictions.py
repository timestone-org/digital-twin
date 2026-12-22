"""关机预测留存、房间生效关机模型时间线与历史补全任务的数据访问。"""

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import case, or_, select
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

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
from platform_server.apps.hvac.crud.ac_startup_predictions import PredictionKey
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
    RoomShutdownModelHistory,
)
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_RUNNING,
    PREDICTION_SOURCE_RECORDED,
)


class AcShutdownPredictionCrud(CrudBase[AcShutdownPrediction]):
    """`hvac_ac_shutdown_predictions` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(AcShutdownPrediction)

    async def map_by_room_moments(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        moments: Sequence[datetime],
    ) -> dict[PredictionKey, AcShutdownPrediction]:
        """按房间和关机起始时刻批量加载留存预测。

        Args: session, room_id, moments。
        """
        if not moments:
            return {}
        rows = await session.scalars(
            select(AcShutdownPrediction).where(
                AcShutdownPrediction.room_id == room_id,
                AcShutdownPrediction.started_at.in_(list(set(moments))),
            )
        )
        return {
            (row.started_at, tuple(row.running_set)): row for row in rows.all()
        }

    async def upsert_many(
        self,
        session: AsyncSession,
        predictions: Sequence[AcShutdownPrediction],
    ) -> None:
        """按自然键批量写入关机预测；已有 recorded 记录绝不被覆盖。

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
            await _upsert_many_postgres(session, ordered, now)
            return
        if dialect == "mysql":
            await _upsert_many_mysql(session, ordered, now)
            return
        for item in ordered:
            inserted = await insert_if_absent(
                session, AcShutdownPrediction, _prediction_values(item, now)
            )
            if not inserted:
                await update_matching(
                    session,
                    AcShutdownPrediction,
                    (
                        AcShutdownPrediction.room_id == item.room_id,
                        AcShutdownPrediction.started_at == item.started_at,
                        AcShutdownPrediction.running_set
                        == list(item.running_set),
                        AcShutdownPrediction.prediction_source
                        != PREDICTION_SOURCE_RECORDED,
                    ),
                    {
                        "predicted_loss_minutes": item.predicted_loss_minutes,
                        "predicted_model_id": item.predicted_model_id,
                        "predicted_model_version_id": (
                            item.predicted_model_version_id
                        ),
                        "prediction_source": item.prediction_source,
                        "predicted_at": item.predicted_at,
                        "updated_at": now,
                    },
                )


class RoomShutdownModelHistoryCrud(CrudBase[RoomShutdownModelHistory]):
    """`hvac_room_shutdown_model_history` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(RoomShutdownModelHistory)

    async def latest(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> RoomShutdownModelHistory | None:
        """取房间最新一条关机生效模型时间线记录。Args: session, room_id。"""
        result = await session.execute(
            select(RoomShutdownModelHistory)
            .where(RoomShutdownModelHistory.room_id == room_id)
            .order_by(
                RoomShutdownModelHistory.effective_at.desc(),
                RoomShutdownModelHistory.id.desc(),
            )
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> list[RoomShutdownModelHistory]:
        """按生效时刻升序返回房间完整关机模型时间线。

        Args: session, room_id。
        """
        result = await session.execute(
            select(RoomShutdownModelHistory)
            .where(RoomShutdownModelHistory.room_id == room_id)
            .order_by(
                RoomShutdownModelHistory.effective_at.asc(),
                RoomShutdownModelHistory.id.asc(),
            )
        )
        return list(result.scalars().all())

    async def rooms_with_history(self, session: AsyncSession) -> set[uuid.UUID]:
        """已有至少一条关机时间线记录的房间 ID 集合。Args: session。"""
        rows = await session.scalars(
            select(RoomShutdownModelHistory.room_id).distinct()
        )
        return set(rows.all())


class AcShutdownPredictionBackfillCrud(CrudBase[AcShutdownPredictionBackfill]):
    """`hvac_shutdown_pred_backfills` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(AcShutdownPredictionBackfill)

    async def find_active(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> AcShutdownPredictionBackfill | None:
        """取房间当前在途（queued/running）的关机预测补全任务。

        Args: session, room_id。
        """
        result = await session.execute(
            select(AcShutdownPredictionBackfill)
            .where(
                AcShutdownPredictionBackfill.room_id == room_id,
                AcShutdownPredictionBackfill.status.in_(
                    (BACKFILL_STATUS_QUEUED, BACKFILL_STATUS_RUNNING)
                ),
            )
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID, *, limit: int = 10
    ) -> list[AcShutdownPredictionBackfill]:
        """按创建时间倒序取房间最近若干条关机预测补全任务。

        Args: session, room_id, limit。
        """
        result = await session.execute(
            select(AcShutdownPredictionBackfill)
            .where(AcShutdownPredictionBackfill.room_id == room_id)
            .order_by(
                AcShutdownPredictionBackfill.created_at.desc(),
                AcShutdownPredictionBackfill.id.desc(),
            )
            .limit(limit)
        )
        return list(result.scalars().all())

    async def latest_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> AcShutdownPredictionBackfill | None:
        """取房间最新一条关机预测补全任务。Args: session, room_id。"""
        items = await self.list_by_room(session, room_id, limit=1)
        return items[0] if items else None

    async def claim_next(
        self, session: AsyncSession, *, now: datetime, lease_seconds: int
    ) -> AcShutdownPredictionBackfill | None:
        """原子认领一条待执行或租约已过期的关机补全任务。

        Args: session, now, lease_seconds。
        """
        row = await session.scalar(
            select(AcShutdownPredictionBackfill)
            .where(
                or_(
                    AcShutdownPredictionBackfill.status
                    == BACKFILL_STATUS_QUEUED,
                    (
                        AcShutdownPredictionBackfill.status
                        == BACKFILL_STATUS_RUNNING
                    )
                    & (
                        AcShutdownPredictionBackfill.lease_until.is_(None)
                        | (AcShutdownPredictionBackfill.lease_until <= now)
                    ),
                )
            )
            .order_by(
                AcShutdownPredictionBackfill.created_at.asc(),
                AcShutdownPredictionBackfill.id.asc(),
            )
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
        prediction: AcShutdownPrediction,
    ) -> int:
        """把补全结果写回单条关机事件行，绝不覆盖 recorded 记录。

        Args: session, episode_id, prediction。
        """
        return await update_matching(
            session,
            AcShutdownEpisode,
            (
                AcShutdownEpisode.id == episode_id,
                or_(
                    AcShutdownEpisode.prediction_source.is_(None),
                    AcShutdownEpisode.prediction_source
                    != PREDICTION_SOURCE_RECORDED,
                ),
            ),
            {
                "predicted_loss_minutes": prediction.predicted_loss_minutes,
                "predicted_model_id": prediction.predicted_model_id,
                "predicted_model_version_id": (
                    prediction.predicted_model_version_id
                ),
                "prediction_source": prediction.prediction_source,
                "updated_at": utc_now(),
            },
        )


async def _upsert_many_postgres(
    session: AsyncSession,
    ordered: Sequence[AcShutdownPrediction],
    now: datetime,
) -> None:
    """使用 PostgreSQL 批量 upsert 写入关机预测且不覆盖 recorded。

    Args: session, ordered, now。
    """
    statement = insert(AcShutdownPrediction).values(
        [_prediction_values(item, now) for item in ordered]
    )
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=[
                AcShutdownPrediction.room_id,
                AcShutdownPrediction.started_at,
                AcShutdownPrediction.running_set,
            ],
            set_={
                "predicted_loss_minutes": (
                    statement.excluded.predicted_loss_minutes
                ),
                "predicted_model_id": statement.excluded.predicted_model_id,
                "predicted_model_version_id": (
                    statement.excluded.predicted_model_version_id
                ),
                "prediction_source": statement.excluded.prediction_source,
                "predicted_at": statement.excluded.predicted_at,
                "updated_at": now,
            },
            where=(
                AcShutdownPrediction.prediction_source
                != PREDICTION_SOURCE_RECORDED
            ),
        )
    )


async def _upsert_many_mysql(
    session: AsyncSession,
    ordered: Sequence[AcShutdownPrediction],
    now: datetime,
) -> None:
    """使用 MySQL 批量 upsert 写入关机预测且不覆盖 recorded。

    Args: session, ordered, now。
    """
    room_keys = [
        f"hvac:shutdown_pred:{room_id}"
        for room_id in {item.room_id for item in ordered}
    ]
    await acquire_tx_locks(session, room_keys, schema="platform")
    stmt = mysql_dialect.insert(AcShutdownPrediction).values(
        [_prediction_values(item, now) for item in ordered]
    )
    can_overwrite = (
        AcShutdownPrediction.prediction_source != PREDICTION_SOURCE_RECORDED
    )
    columns = (
        (
            "predicted_loss_minutes",
            AcShutdownPrediction.predicted_loss_minutes,
        ),
        ("predicted_model_id", AcShutdownPrediction.predicted_model_id),
        (
            "predicted_model_version_id",
            AcShutdownPrediction.predicted_model_version_id,
        ),
        ("predicted_at", AcShutdownPrediction.predicted_at),
        ("updated_at", AcShutdownPrediction.updated_at),
        ("prediction_source", AcShutdownPrediction.prediction_source),
    )
    await session.execute(
        stmt.on_duplicate_key_update(
            [
                (name, case((can_overwrite, stmt.inserted[name]), else_=col))
                for name, col in columns
            ]
        )
    )


def _prediction_values(
    item: AcShutdownPrediction, now: datetime
) -> dict[str, object]:
    """构造单条关机预测的批量插入字段字典。Args: item, now。"""
    return {
        "id": uuid7(),
        "room_id": item.room_id,
        "started_at": item.started_at,
        "running_set": list(item.running_set),
        "predicted_loss_minutes": item.predicted_loss_minutes,
        "predicted_model_id": item.predicted_model_id,
        "predicted_model_version_id": item.predicted_model_version_id,
        "prediction_source": item.prediction_source,
        "predicted_at": item.predicted_at,
        "created_at": now,
        "updated_at": now,
    }


ac_shutdown_prediction_crud = AcShutdownPredictionCrud()
room_shutdown_model_history_crud = RoomShutdownModelHistoryCrud()
ac_shutdown_backfill_crud = AcShutdownPredictionBackfillCrud()
