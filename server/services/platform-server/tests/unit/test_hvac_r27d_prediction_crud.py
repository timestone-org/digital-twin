"""验证开关机预测留存、模型时间线与历史补全任务通用数据访问基类的跨方言契约。"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.dialects import mysql, postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import _prediction_base as prediction_base
from platform_server.apps.hvac.crud import (
    ac_shutdown_backfill_crud,
    ac_shutdown_prediction_crud,
    ac_startup_backfill_crud,
    ac_startup_prediction_crud,
    room_model_history_crud,
    room_shutdown_model_history_crud,
)
from platform_server.apps.hvac.crud._prediction_base import (
    EpisodePredictionCrudBase,
    PredictionBackfillCrudBase,
    RoomModelHistoryCrudBase,
)
from platform_server.apps.hvac.models import (
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
    AcStartupPrediction,
    AcStartupPredictionBackfill,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_RUNNING,
    PREDICTION_SOURCE_BACKFILLED,
)

ROOM_A = uuid.UUID("01960000-0000-7000-8000-000000002001")  # 测试房间甲
ROOM_B = uuid.UUID("01960000-0000-7000-8000-000000002002")  # 测试房间乙
BATCH_ID = uuid.UUID("01960000-0000-7000-8000-000000002003")  # 测试批次标识
EPISODE_ID = uuid.UUID("01960000-0000-7000-8000-000000002004")  # 测试事件标识
MODEL_ID = uuid.UUID("01960000-0000-7000-8000-000000002005")  # 测试模型标识
VERSION_ID = uuid.UUID("01960000-0000-7000-8000-000000002006")  # 模型版本标识
BASE_TIME = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)  # 测试基准时刻
PG_DIALECT = postgresql.dialect()  # PostgreSQL 编译方言
MYSQL_DIALECT = mysql.dialect()  # MySQL 编译方言


def _recording_session(
    dialect_name: str = "postgresql",
    *,
    scalars_values: list[Any] | None = None,
    scalar_value: Any = None,
    scalar_one_or_none_value: Any = None,
    rowcount: int = 1,
) -> tuple[MagicMock, list[str]]:
    """构造记录已编译 SQL 的异步会话替身。

    Args: dialect_name, scalars_values, scalar_value,
        scalar_one_or_none_value, rowcount。
    """
    captured: list[str] = []
    dialect_object: Any = (
        PG_DIALECT if dialect_name == "postgresql" else MYSQL_DIALECT
    )

    async def _execute(statement: Any, *_args: Any, **_kwargs: Any) -> Any:
        """编译并记录语句并返回预置结果。

        Args: statement, _args, _kwargs。
        """
        captured.append(str(statement.compile(dialect=dialect_object)))
        result = MagicMock()
        result.rowcount = rowcount
        result.scalar_one_or_none.return_value = scalar_one_or_none_value
        scalars = MagicMock()
        scalars.all.return_value = list(scalars_values or [])
        result.scalars.return_value = scalars
        return result

    async def _scalars(statement: Any, *_args: Any, **_kwargs: Any) -> Any:
        """编译并记录标量列表语句。Args: statement, _args, _kwargs。"""
        captured.append(str(statement.compile(dialect=dialect_object)))
        result = MagicMock()
        result.all.return_value = list(scalars_values or [])
        return result

    async def _scalar(statement: Any, *_args: Any, **_kwargs: Any) -> Any:
        """编译并记录单标量查询语句。Args: statement, _args, _kwargs。"""
        captured.append(str(statement.compile(dialect=dialect_object)))
        return scalar_value

    session = MagicMock(spec=AsyncSession)
    session.bind = MagicMock()
    session.bind.dialect = MagicMock()
    session.bind.dialect.name = dialect_name
    session.execute = AsyncMock(side_effect=_execute)
    session.scalars = AsyncMock(side_effect=_scalars)
    session.scalar = AsyncMock(side_effect=_scalar)
    session.flush = AsyncMock()
    return session, captured


def _make_startup_prediction(
    room_id: uuid.UUID = ROOM_A, offset_minutes: int = 0
) -> AcStartupPrediction:
    """构造开机预测留存测试实体。

    Args: room_id, offset_minutes。
    """
    moment = BASE_TIME + timedelta(minutes=offset_minutes)
    return AcStartupPrediction(
        room_id=room_id,
        started_at=moment,
        running_set=["K01"],
        predicted_duration_minutes=12.5,
        predicted_model_id=MODEL_ID,
        predicted_model_version_id=VERSION_ID,
        prediction_source=PREDICTION_SOURCE_BACKFILLED,
        predicted_at=moment,
    )


def _make_shutdown_prediction(
    room_id: uuid.UUID = ROOM_A, offset_minutes: int = 0
) -> AcShutdownPrediction:
    """构造关机预测留存测试实体。

    Args: room_id, offset_minutes。
    """
    moment = BASE_TIME + timedelta(minutes=offset_minutes)
    return AcShutdownPrediction(
        room_id=room_id,
        started_at=moment,
        running_set=["K01"],
        predicted_loss_minutes=9.5,
        predicted_model_id=MODEL_ID,
        predicted_model_version_id=VERSION_ID,
        prediction_source=PREDICTION_SOURCE_BACKFILLED,
        predicted_at=moment,
    )


@pytest.mark.parametrize(
    ("crud", "factory", "table_name", "value_column", "lock_prefix"),
    [
        (
            ac_startup_prediction_crud,
            _make_startup_prediction,
            "hvac_ac_startup_predictions",
            "predicted_duration_minutes",
            "hvac:startup_pred",
        ),
        (
            ac_shutdown_prediction_crud,
            _make_shutdown_prediction,
            "hvac_ac_shutdown_predictions",
            "predicted_loss_minutes",
            "hvac:shutdown_pred",
        ),
    ],
    ids=["startup", "shutdown"],
)
async def test_prediction_crud_map_and_upsert_across_all_dialects(
    monkeypatch: pytest.MonkeyPatch,
    crud: EpisodePredictionCrudBase[Any],
    factory: Any,
    table_name: str,
    value_column: str,
    lock_prefix: str,
) -> None:
    """验证预测留存基类的批量映射与 PG/MySQL/兜底三方言写入契约。

    Args: monkeypatch, crud, factory, table_name, value_column, lock_prefix。
    """
    row = factory(ROOM_A, 0)
    empty_session, _ = _recording_session()
    assert await crud.map_by_room_moments(empty_session, ROOM_A, []) == {}
    await crud.upsert_many(empty_session, [])
    empty_session.execute.assert_not_awaited()
    empty_session.scalars.assert_not_awaited()

    map_session, map_sql = _recording_session(scalars_values=[row])
    mapped = await crud.map_by_room_moments(
        map_session, ROOM_A, [BASE_TIME, BASE_TIME]
    )
    assert mapped == {(BASE_TIME, ("K01",)): row}
    assert table_name in map_sql[0]

    second = factory(ROOM_B, 5)
    pg_session, pg_sql = _recording_session("postgresql")
    await crud.upsert_many(pg_session, [second, row])
    assert f"INSERT INTO platform.{table_name}" in pg_sql[0]
    assert (
        "ON CONFLICT (room_id, started_at, running_set) DO UPDATE SET"
        in pg_sql[0]
    )
    assert f"{value_column} = excluded.{value_column}" in pg_sql[0]
    assert f"platform.{table_name}.prediction_source !=" in pg_sql[0]

    lock_mock = AsyncMock()
    monkeypatch.setattr(prediction_base, "acquire_tx_locks", lock_mock)
    mysql_session, mysql_sql = _recording_session("mysql")
    await crud.upsert_many(mysql_session, [second, row])
    lock_mock.assert_awaited_once()
    lock_keys = lock_mock.await_args.args[1]
    assert sorted(lock_keys) == sorted(
        [f"{lock_prefix}:{ROOM_A}", f"{lock_prefix}:{ROOM_B}"]
    )
    assert lock_mock.await_args.kwargs == {"schema": "platform"}
    assert "ON DUPLICATE KEY UPDATE" in mysql_sql[0]
    update_clause = mysql_sql[0].split("ON DUPLICATE KEY UPDATE", maxsplit=1)[1]
    assert f"{value_column} = CASE WHEN" in update_clause
    assert update_clause.index("updated_at = CASE WHEN") < update_clause.index(
        "prediction_source = CASE WHEN"
    )

    insert_mock = AsyncMock(side_effect=[True, False])
    update_mock = AsyncMock(return_value=1)
    monkeypatch.setattr(prediction_base, "insert_if_absent", insert_mock)
    monkeypatch.setattr(prediction_base, "update_matching", update_mock)
    fallback_session, _ = _recording_session("sqlite")
    await crud.upsert_many(fallback_session, [second, row])
    assert insert_mock.await_count == 2
    update_mock.assert_awaited_once()
    assert value_column in update_mock.await_args.args[3]


@pytest.mark.parametrize(
    ("crud", "history_model", "table_name"),
    [
        (
            room_model_history_crud,
            RoomStartupModelHistory,
            "hvac_room_model_history",
        ),
        (
            room_shutdown_model_history_crud,
            RoomShutdownModelHistory,
            "hvac_room_shutdown_model_history",
        ),
    ],
    ids=["startup", "shutdown"],
)
async def test_room_model_history_crud_queries_generate_expected_sql(
    crud: RoomModelHistoryCrudBase[Any],
    history_model: (
        type[RoomStartupModelHistory] | type[RoomShutdownModelHistory]
    ),
    table_name: str,
) -> None:
    """验证房间生效模型时间线通用基类的最新项、列表与房间集合查询。

    Args: crud, history_model, table_name。
    """
    entry = history_model(
        room_id=ROOM_A,
        effective_at=BASE_TIME,
        model_id=MODEL_ID,
        bindings_json=[],
        updated_by="tester",
    )
    session, captured = _recording_session(
        scalars_values=[entry], scalar_one_or_none_value=entry
    )
    assert await crud.latest(session, ROOM_A) is entry
    assert await crud.list_by_room(session, ROOM_A) == [entry]

    rooms_session, rooms_sql = _recording_session(
        scalars_values=[ROOM_A, ROOM_B]
    )
    assert await crud.rooms_with_history(rooms_session) == {ROOM_A, ROOM_B}

    assert table_name in captured[0]
    assert "effective_at DESC" in captured[0]
    assert "LIMIT" in captured[0]
    assert "effective_at ASC" in captured[1]
    assert "SELECT DISTINCT" in rooms_sql[0]


@pytest.mark.parametrize(
    (
        "crud",
        "backfill_model",
        "prediction_factory",
        "backfill_table",
        "episode_table",
        "value_column",
    ),
    [
        (
            ac_startup_backfill_crud,
            AcStartupPredictionBackfill,
            _make_startup_prediction,
            "hvac_startup_pred_backfills",
            "hvac_ac_startup_episodes",
            "predicted_duration_minutes",
        ),
        (
            ac_shutdown_backfill_crud,
            AcShutdownPredictionBackfill,
            _make_shutdown_prediction,
            "hvac_shutdown_pred_backfills",
            "hvac_ac_shutdown_episodes",
            "predicted_loss_minutes",
        ),
    ],
    ids=["startup", "shutdown"],
)
async def test_backfill_crud_queries_claim_and_episode_update(
    crud: PredictionBackfillCrudBase[Any, Any, Any],
    backfill_model: (
        type[AcStartupPredictionBackfill] | type[AcShutdownPredictionBackfill]
    ),
    prediction_factory: Any,
    backfill_table: str,
    episode_table: str,
    value_column: str,
) -> None:
    """验证历史预测补全任务基类的在途查询、认领加锁与事件安全回写。

    Args: crud, backfill_model, prediction_factory, backfill_table,
        episode_table, value_column。
    """
    job = backfill_model(
        room_id=ROOM_A,
        batch_id=BATCH_ID,
        status=BACKFILL_STATUS_QUEUED,
        requested_by="tester",
    )
    session, captured = _recording_session(
        scalars_values=[job],
        scalar_value=job,
        scalar_one_or_none_value=job,
        rowcount=1,
    )

    assert await crud.find_active(session, ROOM_A) is job
    assert await crud.list_by_room(session, ROOM_A, limit=5) == [job]
    assert await crud.latest_by_room(session, ROOM_A) is job

    claimed = await crud.claim_next(session, now=BASE_TIME, lease_seconds=90)
    assert claimed is job
    assert job.status == BACKFILL_STATUS_RUNNING
    assert job.lease_until == BASE_TIME + timedelta(seconds=90)
    session.flush.assert_awaited_once()

    empty_session, empty_sql = _recording_session(
        scalars_values=[], scalar_value=None
    )
    assert await crud.latest_by_room(empty_session, ROOM_A) is None
    assert (
        await crud.claim_next(empty_session, now=BASE_TIME, lease_seconds=60)
        is None
    )
    empty_session.flush.assert_not_awaited()

    prediction = prediction_factory(ROOM_A, 0)
    updated = await crud.update_episode_prediction(
        session, EPISODE_ID, prediction
    )
    assert updated == 1

    assert backfill_table in captured[0]
    assert "IN" in captured[0]
    assert "created_at DESC" in captured[1]
    assert "FOR UPDATE SKIP LOCKED" in captured[3]
    assert "FOR UPDATE SKIP LOCKED" in empty_sql[1]
    assert f"UPDATE platform.{episode_table}" in captured[4]
    assert f"{value_column}=" in captured[4]
    assert "prediction_source IS NULL" in captured[4]
    assert "prediction_source !=" in captured[4]
