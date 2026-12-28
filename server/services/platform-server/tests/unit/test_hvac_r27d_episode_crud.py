"""验证开关机批次、分片、事件与人工排除通用数据访问基类的跨方言契约。"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from integration.legacy_hvac.shards import (
    list_startup_shards_by_batch,
    mark_startup_shard,
)
from sqlalchemy.dialects import mysql, postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    EpisodePage,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    ac_shutdown_exclusion_crud,
    ac_shutdown_shard_crud,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_exclusion_crud,
    ac_startup_shard_crud,
)
from platform_server.apps.hvac.crud._episode_base import (
    EpisodeBatchCrudBase,
    EpisodeCrudBase,
    EpisodeExclusionCrudBase,
    EpisodeShardCrudBase,
)
from platform_server.apps.hvac.crud.ac_startup_events import _fixed_utc_offset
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
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE
from platform_server.apps.hvac.startup_assessment import ColdStartAssessment
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_TIMEOUT,
    OUTCOME_UNASSESSED,
    OUTCOME_USABLE,
    PREDICTION_SOURCE_BACKFILLED,
    SHARD_STATUS_DONE,
    SHARD_STATUS_FAILED,
)

ROOM_ID = uuid.UUID("01960000-0000-7000-8000-000000001001")  # 测试房间标识
BATCH_ID = uuid.UUID("01960000-0000-7000-8000-000000001002")  # 测试批次标识
BATCH_OLD = uuid.UUID("01960000-0000-7000-8000-000000001003")  # 旧测试批次标识
MODEL_ID = uuid.UUID("01960000-0000-7000-8000-000000001004")  # 测试模型标识
VERSION_ID = uuid.UUID("01960000-0000-7000-8000-000000001005")  # 模型版本标识
BASE_TIME = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)  # 测试基准时刻
PG_DIALECT = postgresql.dialect()  # PostgreSQL 编译方言
MYSQL_DIALECT = mysql.dialect()  # MySQL 编译方言


def _dialect_for(name: str) -> Any:
    """按方言名返回对应的 SQLAlchemy 编译方言对象。

    Args: name。
    """
    return PG_DIALECT if name == "postgresql" else MYSQL_DIALECT


def _recording_session(
    dialect_name: str = "postgresql",
    *,
    scalars_values: list[Any] | None = None,
    all_rows: list[Any] | None = None,
    scalar_one_value: Any = 0,
    scalar_one_or_none_value: Any = None,
    first_value: Any = None,
    rowcount: int = 1,
) -> tuple[MagicMock, list[str]]:
    """构造记录已执行 SQL 编译结果的异步会话替身。

    Args: dialect_name, scalars_values, all_rows, scalar_one_value,
        scalar_one_or_none_value, first_value, rowcount。
    """
    captured: list[str] = []
    dialect_object = _dialect_for(dialect_name)

    def _make_result() -> MagicMock:
        """构造单次查询执行返回的结果替身。"""
        result = MagicMock()
        result.rowcount = rowcount
        result.scalar_one.return_value = scalar_one_value
        result.scalar_one_or_none.return_value = scalar_one_or_none_value
        result.all.return_value = list(all_rows or [])
        result.__iter__.return_value = iter(list(all_rows or []))
        scalars = MagicMock()
        scalars.all.return_value = list(scalars_values or [])
        scalars.first.return_value = first_value
        result.scalars.return_value = scalars
        return result

    async def _execute(statement: Any, *_args: Any, **_kwargs: Any) -> Any:
        """编译并记录单条语句后返回预置结果。

        Args: statement, _args, _kwargs。
        """
        captured.append(str(statement.compile(dialect=dialect_object)))
        return _make_result()

    async def _scalars(statement: Any, *_args: Any, **_kwargs: Any) -> Any:
        """编译并记录标量查询语句后返回预置序列。

        Args: statement, _args, _kwargs。
        """
        captured.append(str(statement.compile(dialect=dialect_object)))
        return iter(list(scalars_values or []))

    session = MagicMock(spec=AsyncSession)
    session.bind = MagicMock()
    session.bind.dialect = MagicMock()
    session.bind.dialect.name = dialect_name
    session.execute = AsyncMock(side_effect=_execute)
    session.scalars = AsyncMock(side_effect=_scalars)
    session.flush = AsyncMock()
    session.add_all = MagicMock()
    return session, captured


def _make_batch(
    model: type[AcStartupBatch] | type[AcShutdownBatch],
) -> AcStartupBatch | AcShutdownBatch:
    """构造指定模型的批次测试实体。

    Args: model。
    """
    return model(
        id=BATCH_ID,
        room_id=ROOM_ID,
        params_fingerprint="a" * 64,
        logic_version=1,
        window_start=BASE_TIME,
        window_end=BASE_TIME + timedelta(hours=1),
        status=BATCH_STATUS_READY,
        is_current=False,
    )


def _make_startup_episode() -> AcStartupEpisode:
    """构造带预测字段的开机事件测试实体。"""
    return AcStartupEpisode(
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        started_at=BASE_TIME,
        running_set=["K01"],
        complied_at=BASE_TIME + timedelta(minutes=15),
        duration_minutes=15,
        outcome=OUTCOME_USABLE,
        readings={"K01": {"workshop_temp_avg": 26.5}},
        idle_minutes=60,
        predicted_duration_minutes=14.0,
        predicted_model_id=MODEL_ID,
        predicted_model_version_id=VERSION_ID,
        prediction_source=PREDICTION_SOURCE_BACKFILLED,
    )


def _make_shutdown_episode() -> AcShutdownEpisode:
    """构造带斜率与预测字段的关机事件测试实体。"""
    return AcShutdownEpisode(
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        started_at=BASE_TIME,
        running_set=["K01"],
        lost_at=BASE_TIME + timedelta(minutes=20),
        loss_minutes=20,
        hold_minutes=19,
        outcome=SHUTDOWN_OUTCOME_USABLE,
        readings={"K01": {"workshop_temp_avg": 25.0}},
        temp_slope_5m=0.1,
        humidity_slope_5m=-0.2,
        predicted_loss_minutes=18.5,
        predicted_model_id=MODEL_ID,
        predicted_model_version_id=VERSION_ID,
        prediction_source=PREDICTION_SOURCE_BACKFILLED,
    )


@pytest.mark.parametrize(
    ("crud", "model", "table_name"),
    [
        (ac_startup_batch_crud, AcStartupBatch, "hvac_ac_startup_batches"),
        (ac_shutdown_batch_crud, AcShutdownBatch, "hvac_ac_shutdown_batches"),
    ],
    ids=["startup", "shutdown"],
)
async def test_batch_crud_queries_and_promote_generate_expected_sql(
    crud: EpisodeBatchCrudBase[Any],
    model: type[AcStartupBatch] | type[AcShutdownBatch],
    table_name: str,
) -> None:
    """验证批次通用基类的查询、加锁、当前批次切换与清理语句契约。

    Args: crud, model, table_name。
    """
    batch = _make_batch(model)
    session, captured = _recording_session(
        scalars_values=[batch],
        scalar_one_or_none_value=batch,
        first_value=batch,
    )

    assert await crud.list_by_room(session, ROOM_ID, limit=5) == [batch]
    assert await crud.lock(session, BATCH_ID) is batch
    assert await crud.find_current(session, ROOM_ID) is batch
    assert await crud.find_current(session, ROOM_ID, should_lock=True) is batch
    assert await crud.find_running(session, ROOM_ID) is batch

    room_session, room_sql = _recording_session(scalars_values=[ROOM_ID])
    assert await crud.rooms_with_current(room_session) == [ROOM_ID]

    promote_session, promote_sql = _recording_session()
    await crud.promote_current(promote_session, batch)

    assert table_name in captured[0]
    assert "ORDER BY" in captured[0]
    assert "DESC" in captured[0]
    assert "FOR UPDATE" in captured[1]
    assert "FOR UPDATE" not in captured[2]
    assert "FOR UPDATE" in captured[3]
    assert "status =" in captured[4]
    assert "is_current IS true" in room_sql[0]
    assert "ORDER BY" in room_sql[0]
    assert "ASC" in room_sql[0]
    assert batch.is_current is True
    assert promote_session.flush.await_count == 2
    assert f"UPDATE platform.{table_name}" in promote_sql[0]
    assert "is_current=" in promote_sql[0]


@pytest.mark.parametrize(
    ("crud", "table_name"),
    [
        (ac_startup_batch_crud, "hvac_ac_startup_batches"),
        (ac_shutdown_batch_crud, "hvac_ac_shutdown_batches"),
    ],
    ids=["startup", "shutdown"],
)
async def test_batch_crud_prune_handles_populated_and_empty_branches(
    crud: EpisodeBatchCrudBase[Any],
    table_name: str,
) -> None:
    """验证批次清理同时覆盖存在保留与待删批次以及空集合两条分支。

    Args: crud, table_name。
    """
    session, captured = _recording_session(scalars_values=[BATCH_ID])
    doomed_result = MagicMock()
    doomed_result.scalars.return_value.all.return_value = [BATCH_OLD]
    delete_result = MagicMock()
    captured_non_empty: list[str] = []

    async def _exec_non_empty(statement: Any) -> MagicMock:
        """按调用顺序返回待删批次并记录清理 SQL。Args: statement。"""
        captured_non_empty.append(str(statement.compile(dialect=PG_DIALECT)))
        return doomed_result if len(captured_non_empty) == 1 else delete_result

    session.execute = AsyncMock(side_effect=_exec_non_empty)
    removed = await crud.prune(session, ROOM_ID, keep=3)
    assert removed == [BATCH_OLD]
    assert len(captured) == 1
    assert "NOT IN" in captured_non_empty[0]
    assert captured_non_empty[1].startswith("DELETE FROM ")
    assert f"platform.{table_name}" in captured_non_empty[1]

    empty_session, empty_sql = _recording_session(scalars_values=[])
    assert await crud.prune(empty_session, ROOM_ID, keep=3) == []
    assert len(empty_sql) == 2
    assert "NOT IN" not in empty_sql[1]
    assert "DELETE" not in empty_sql[1]


@pytest.mark.parametrize(
    ("crud", "shard_model", "table_name"),
    [
        (ac_startup_shard_crud, AcStartupShard, "hvac_ac_startup_shards"),
        (ac_shutdown_shard_crud, AcShutdownShard, "hvac_ac_shutdown_shards"),
    ],
    ids=["startup", "shutdown"],
)
async def test_shard_crud_seed_settle_and_count_work_across_dialects(
    crud: EpisodeShardCrudBase[Any],
    shard_model: type[AcStartupShard] | type[AcShutdownShard],
    table_name: str,
) -> None:
    """验证分片通用基类的初始化、条件结算与状态统计行为。

    Args: crud, shard_model, table_name。
    """
    empty_session, _ = _recording_session()
    await crud.seed(empty_session, BATCH_ID, [])
    empty_session.execute.assert_not_awaited()

    pg_session, pg_sql = _recording_session("postgresql")
    await crud.seed(pg_session, BATCH_ID, ["2026-01", "2026-02"])
    assert f"INSERT INTO platform.{table_name}" in pg_sql[0]
    assert "ON CONFLICT (batch_id, month) DO NOTHING" in pg_sql[0]

    mysql_session, mysql_sql = _recording_session("mysql")
    await crud.seed(mysql_session, BATCH_ID, ["2026-01"])
    assert f"INSERT IGNORE INTO platform.{table_name}" in mysql_sql[0]

    shard = shard_model(batch_id=BATCH_ID, month="2026-01")
    hit_session, hit_sql = _recording_session(rowcount=1)
    assert (
        await crud.settle_pending(hit_session, shard, status=SHARD_STATUS_DONE)
        is True
    )
    assert f"UPDATE platform.{table_name}" in hit_sql[0]

    miss_session, _ = _recording_session(rowcount=0)
    assert (
        await crud.settle_pending(
            miss_session,
            shard,
            status=SHARD_STATUS_FAILED,
            error="读取超时",
        )
        is False
    )

    count_session, count_sql = _recording_session(
        all_rows=[(SHARD_STATUS_DONE, 3), (SHARD_STATUS_FAILED, 1)]
    )
    assert await crud.count_by_status(count_session, BATCH_ID) == {
        SHARD_STATUS_DONE: 3,
        SHARD_STATUS_FAILED: 1,
    }
    assert "GROUP BY" in count_sql[0]


async def test_startup_shard_crud_relocates_test_only_helpers() -> None:
    """验证开机分片生产类已移除仅测试方法且测试辅助函数等价可用。"""
    assert not hasattr(ac_startup_shard_crud, "mark")
    assert not hasattr(ac_startup_shard_crud, "list_by_batch")

    shard = AcStartupShard(batch_id=BATCH_ID, month="2026-01")
    pg_session, pg_sql = _recording_session("postgresql")
    await mark_startup_shard(
        pg_session, shard, status=SHARD_STATUS_FAILED, error="源表不可达"
    )
    assert "ON CONFLICT (batch_id, month) DO UPDATE SET" in pg_sql[0]

    mysql_session, mysql_sql = _recording_session("mysql")
    await mark_startup_shard(mysql_session, shard, status=SHARD_STATUS_DONE)
    assert "ON DUPLICATE KEY UPDATE" in mysql_sql[0]

    list_session, list_sql = _recording_session(scalars_values=[shard])
    assert await list_startup_shards_by_batch(list_session, BATCH_ID) == [shard]
    assert "hvac_ac_startup_shards" in list_sql[0]
    assert "ORDER BY" in list_sql[0]
    assert "month ASC" in list_sql[0]


@pytest.mark.parametrize(
    ("crud", "episode_factory", "table_name", "expected_column"),
    [
        (
            ac_startup_episode_crud,
            _make_startup_episode,
            "hvac_ac_startup_episodes",
            "predicted_duration_minutes",
        ),
        (
            ac_shutdown_episode_crud,
            _make_shutdown_episode,
            "hvac_ac_shutdown_episodes",
            "predicted_loss_minutes",
        ),
    ],
    ids=["startup", "shutdown"],
)
async def test_episode_crud_upsert_and_basic_queries_match_dialects(
    crud: EpisodeCrudBase[Any, Any],
    episode_factory: Any,
    table_name: str,
    expected_column: str,
) -> None:
    """验证事件通用基类的跨方言批量 upsert、窗替换与统计查询。

    Args: crud, episode_factory, table_name, expected_column。
    """
    empty_session, _ = _recording_session()
    await crud.upsert_many(empty_session, [])
    empty_session.execute.assert_not_awaited()

    episode = episode_factory()
    pg_session, pg_sql = _recording_session("postgresql")
    await crud.upsert_many(pg_session, [episode])
    assert f"INSERT INTO platform.{table_name}" in pg_sql[0]
    assert "ON CONFLICT (batch_id, started_at) DO UPDATE SET" in pg_sql[0]
    assert f"{expected_column} = excluded.{expected_column}" in pg_sql[0]
    assert "updated_at = now()" in pg_sql[0]

    mysql_session, mysql_sql = _recording_session("mysql")
    await crud.upsert_many(mysql_session, [episode])
    assert f"INSERT INTO platform.{table_name}" in mysql_sql[0]
    assert "ON DUPLICATE KEY UPDATE" in mysql_sql[0]
    assert f"{expected_column} = VALUES({expected_column})" in mysql_sql[0]
    assert "updated_at = CURRENT_TIMESTAMP(6)" in mysql_sql[0]

    window = TimeWindow(start=BASE_TIME, end=BASE_TIME + timedelta(days=1))
    replace_session, replace_sql = _recording_session(rowcount=2)
    removed = await crud.replace_window(
        replace_session, batch_id=BATCH_ID, window=window, episodes=[episode]
    )
    assert removed == 2
    assert replace_sql[0].startswith("DELETE FROM ")
    assert f"platform.{table_name}" in replace_sql[0]
    assert replace_session.flush.await_count == 2
    replace_session.add_all.assert_called_once_with([episode])

    stats_session, stats_sql = _recording_session(
        scalars_values=[episode],
        scalar_one_value=7,
        all_rows=[(OUTCOME_USABLE, 4)],
    )
    assert await crud.count_by_batch(stats_session, BATCH_ID) == 7
    assert await crud.list_by_batch(stats_session, BATCH_ID) == [episode]
    assert await crud.count_missing_predictions(stats_session, BATCH_ID) == 7
    assert await crud.count_by_outcome(stats_session, BATCH_ID) == {
        OUTCOME_USABLE: 4
    }
    assert "started_at ASC" in stats_sql[1]
    assert f"{expected_column} IS NULL" in stats_sql[2]
    assert "GROUP BY" in stats_sql[3]


async def test_shutdown_episode_crud_filters_and_coverage_sql() -> None:
    """验证关机事件基类的分页、全量筛选、预测过滤、排除过滤与覆盖统计。"""
    episode = _make_shutdown_episode()
    session, captured = _recording_session(
        scalars_values=[episode], all_rows=[(["K01"], 5)]
    )
    full_filter = EpisodePage(
        limit=10,
        before=BASE_TIME + timedelta(hours=2),
        outcome=SHUTDOWN_OUTCOME_USABLE,
        running_set=("K01",),
        prediction_source=PREDICTION_SOURCE_BACKFILLED,
        model_version_id=VERSION_ID,
        started_at_gte=BASE_TIME,
        started_at_lt=BASE_TIME + timedelta(days=1),
        should_include_excluded=False,
        has_prediction=True,
    )
    assert await ac_shutdown_episode_crud.page_by_batch(
        session, BATCH_ID, window=full_filter
    ) == [episode]
    assert await ac_shutdown_episode_crud.list_filtered_by_batch(
        session,
        BATCH_ID,
        filters=EpisodePage(limit=5, has_prediction=False),
    ) == [episode]
    assert await ac_shutdown_episode_crud.coverage(session, BATCH_ID) == [
        (["K01"], 5)
    ]

    assert "hvac_ac_shutdown_exclusions" in captured[0]
    assert "predicted_loss_minutes IS NOT NULL" in captured[0]
    assert "started_at DESC" in captured[0]
    assert "LIMIT" in captured[0]
    assert "predicted_loss_minutes IS NULL" in captured[1]
    assert "started_at ASC" in captured[1]
    assert "GROUP BY" in captured[2]
    assert "outcome =" in captured[2]


@pytest.mark.parametrize(
    ("dialect_name", "expected_fragment"),
    [
        ("postgresql", "to_char(timezone("),
        ("mysql", "date_format(coalesce(convert_tz("),
    ],
    ids=["postgresql", "mysql"],
)
async def test_startup_episode_crud_preserves_adr0014_assessment_filters(
    dialect_name: str,
    expected_fragment: str,
) -> None:
    """验证开机事件查询保留 ADR-0014 季节可评估判定及双数据库方言分支。

    Args: dialect_name, expected_fragment。
    """
    assessment = ColdStartAssessment(
        timezone="Asia/Shanghai",
        winter_only=(
            WinterPeriod(start="11-15", end="03-15"),
            WinterPeriod(start="01-01", end="02-28"),
        ),
        non_winter_only=(WinterPeriod(start="12-01", end="02-01"),),
    )
    always = ColdStartAssessment(
        timezone="Asia/Shanghai", is_always_assessable=True
    )
    session, captured = _recording_session(
        dialect_name, all_rows=[(["K01"], 3)]
    )

    await ac_startup_episode_crud.page_by_batch(
        session,
        BATCH_ID,
        window=EpisodePage(limit=20, outcome=OUTCOME_USABLE),
        assessment=assessment,
    )
    await ac_startup_episode_crud.page_by_batch(
        session,
        BATCH_ID,
        window=EpisodePage(limit=20, outcome=OUTCOME_UNASSESSED),
        assessment=assessment,
    )
    await ac_startup_episode_crud.list_filtered_by_batch(
        session,
        BATCH_ID,
        filters=EpisodePage(limit=20, outcome=OUTCOME_TIMEOUT),
        assessment=assessment,
    )
    await ac_startup_episode_crud.list_filtered_by_batch(
        session,
        BATCH_ID,
        filters=EpisodePage(limit=20),
        assessment=None,
    )
    await ac_startup_episode_crud.page_by_batch(
        session,
        BATCH_ID,
        window=EpisodePage(limit=20),
        assessment=None,
    )
    assert await ac_startup_episode_crud.coverage(
        session, BATCH_ID, assessment=always
    ) == [(["K01"], 3)]

    assert expected_fragment in captured[0]
    assert "BETWEEN" in captured[0]
    assert expected_fragment in captured[1]
    assert "NOT (" in captured[1]
    assert expected_fragment not in captured[2]
    assert "outcome =" in captured[2]
    assert "outcome =" not in captured[3]
    assert "outcome =" not in captured[4]
    assert _fixed_utc_offset("Asia/Shanghai") == "+08:00"
    assert _fixed_utc_offset("Etc/GMT+5") == "-05:00"


@pytest.mark.parametrize(
    ("crud", "exclusion_model", "exclusion_table", "episode_table"),
    [
        (
            ac_startup_exclusion_crud,
            AcStartupExclusion,
            "hvac_ac_startup_exclusions",
            "hvac_ac_startup_episodes",
        ),
        (
            ac_shutdown_exclusion_crud,
            AcShutdownExclusion,
            "hvac_ac_shutdown_exclusions",
            "hvac_ac_shutdown_episodes",
        ),
    ],
    ids=["startup", "shutdown"],
)
async def test_exclusion_crud_operations_cover_all_methods(
    crud: EpisodeExclusionCrudBase[Any, Any],
    exclusion_model: type[AcStartupExclusion] | type[AcShutdownExclusion],
    exclusion_table: str,
    episode_table: str,
) -> None:
    """验证人工排除通用基类的查询、跨方言 upsert、映射、未匹配统计与删除。

    Args: crud, exclusion_model, exclusion_table, episode_table。
    """
    exclusion = exclusion_model(
        room_id=ROOM_ID,
        started_at=BASE_TIME,
        reason="异常数据",
        excluded_by="tester",
    )
    session, captured = _recording_session(
        "postgresql",
        scalars_values=[exclusion],
        scalar_one_value=2,
        scalar_one_or_none_value=exclusion,
        rowcount=1,
    )

    assert await crud.list_by_room(session, ROOM_ID) == [exclusion]
    assert await crud.map_by_room(session, ROOM_ID) == {BASE_TIME: exclusion}
    await crud.upsert(session, exclusion)
    assert (
        await crud.count_unmatched(session, room_id=ROOM_ID, batch_id=BATCH_ID)
        == 2
    )
    assert (
        await crud.find(session, room_id=ROOM_ID, started_at=BASE_TIME)
        is exclusion
    )
    assert await crud.delete_by_key(session, ROOM_ID, BASE_TIME) == 1

    mysql_session, mysql_sql = _recording_session("mysql")
    await crud.upsert(mysql_session, exclusion)

    assert exclusion_table in captured[0]
    assert "ON CONFLICT (room_id, started_at) DO UPDATE SET" in captured[2]
    assert episode_table in captured[3]
    assert "EXISTS" in captured[3]
    assert captured[5].startswith("DELETE FROM ")
    assert f"platform.{exclusion_table}" in captured[5]
    assert "ON DUPLICATE KEY UPDATE" in mysql_sql[0]
