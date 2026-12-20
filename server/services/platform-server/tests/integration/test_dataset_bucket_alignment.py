"""时间桶边界对齐集成测试。

验证分桶起点计算、增量跨桶语义与回看边界在多时区和夏令时场景下与数据库一致。
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from integration.dataset_helpers import ArchiveWriter, Sample
from platform_server.apps.collect.services import ReadOnlyHistorySource
from platform_server.apps.dataset.services.aggregate import (
    BucketWindow,
    PointColumn,
    aggregate_cells,
    build_bucket_query,
)
from platform_server.apps.dataset.services.buckets import (
    bucket_start,
    build_bucket_expression,
)
from platform_server.settings import Settings

pytestmark = pytest.mark.requires_postgres


async def test_archive_connection_uses_the_history_budget(
    archive: ArchiveWriter, settings: Settings
) -> None:
    """验证归档查询沿用历史连接的完整超时预算。Args: archive, settings。"""
    async with archive.database.session() as session:
        applied = await session.scalar(
            text(
                "SELECT extract(epoch FROM "
                "current_setting('statement_timeout')::interval) * 1000"
            )
        )
    assert applied == settings.collect_history_statement_timeout_ms


WIDTHS = (  # 待核验的桶宽样本集合
    timedelta(seconds=1),
    timedelta(seconds=7),
    timedelta(seconds=11),
    timedelta(seconds=90),
    timedelta(minutes=7),
    timedelta(minutes=13),
    timedelta(hours=1),
    timedelta(hours=5),
    timedelta(hours=7),
    timedelta(days=1),
)
# 覆盖常规与夏令时时区
ZONES = ("Asia/Shanghai", "UTC", "America/New_York", "Europe/Berlin")
MOMENTS = (  # 覆盖常规时刻与夏令时切换日
    datetime(2026, 8, 24, 3, 17, 43, 512_000, tzinfo=UTC),
    datetime(1999, 5, 5, 20, 1, 2, tzinfo=UTC),
    datetime(2026, 3, 8, 9, 30, tzinfo=UTC),
    datetime(2026, 11, 1, 5, 45, tzinfo=UTC),
)


async def bucket_in_sql(
    history_source: ReadOnlyHistorySource,
    *,
    moment: datetime,
    width: timedelta,
    zone: str,
) -> datetime:
    """查询指定时刻在给定桶宽与时区下的桶起点。

    Args: history_source, moment, width, zone。
    """
    rows = await history_source.fetch_all(
        "SELECT "  # noqa: S608  # 表达式来自固定定义，查询参数均已绑定
        + build_bucket_expression()
        + " AS bucket_start FROM (SELECT CAST(:moment AS timestamptz) AS ts)"
        " AS sample",
        {"bucket_width": width, "moment": moment, "bucket_timezone": zone},
    )
    found = rows[0]["bucket_start"]
    assert isinstance(found, datetime)
    return found.astimezone(UTC)


@pytest.mark.parametrize("zone", ZONES)
async def test_every_width_and_moment_lands_where_postgres_puts_it(
    history_source: ReadOnlyHistorySource, zone: str
) -> None:
    """验证各桶宽与时刻组合的分桶起点与数据库结果一致。

    Args: history_source, zone。
    """
    mismatched: list[str] = []
    for width in WIDTHS:
        for moment in MOMENTS:
            in_sql = await bucket_in_sql(
                history_source, moment=moment, width=width, zone=zone
            )
            in_python = bucket_start(moment, interval=width, timezone=zone)
            if in_sql != in_python:
                mismatched.append(
                    f"{zone} {width} {moment:%Y-%m-%dT%H:%M:%S}:"
                    f" sql={in_sql.isoformat()} py={in_python.isoformat()}"
                )
    assert mismatched == []


async def test_the_seven_minute_width_would_catch_a_wrong_origin(
    history_source: ReadOnlyHistorySource,
) -> None:
    """验证七分钟桶宽能够区分错误的分桶原点。Args: history_source。"""
    width = timedelta(minutes=7)
    assert 172_800 % int(width.total_seconds()) != 0
    moment = datetime(2026, 8, 24, 3, 17, 43, tzinfo=UTC)
    in_sql = await bucket_in_sql(
        history_source, moment=moment, width=width, zone="Asia/Shanghai"
    )
    wrong_origin_would_give = in_sql + timedelta(minutes=4)
    assert (
        bucket_start(moment, interval=width, timezone="Asia/Shanghai")
        == in_sql
        != wrong_origin_would_give
    )


@pytest.mark.parametrize(
    "case",
    [
        (
            datetime(2026, 11, 1, 5, 45, tzinfo=UTC),
            timedelta(seconds=1),
            datetime(2026, 11, 1, 6, 45, tzinfo=UTC),
        ),
        (
            datetime(2026, 11, 1, 6, 45, tzinfo=UTC),
            timedelta(seconds=1),
            datetime(2026, 11, 1, 6, 45, tzinfo=UTC),
        ),
        (
            datetime(2026, 3, 8, 7, 0, tzinfo=UTC),
            timedelta(seconds=11),
            datetime(2026, 3, 8, 7, 59, 50, tzinfo=UTC),
        ),
        (
            datetime(2026, 3, 8, 7, 0, tzinfo=UTC),
            timedelta(minutes=13),
            datetime(2026, 3, 8, 7, 54, tzinfo=UTC),
        ),
    ],
    ids=(
        "autumn-first",
        "autumn-second",
        "spring-eleven-seconds",
        "spring-thirteen-minutes",
    ),
)
async def test_the_production_query_keeps_postgres_wall_clock_bucket_identity(
    history_source: ReadOnlyHistorySource,
    archive: ArchiveWriter,
    case: tuple[datetime, timedelta, datetime],
) -> None:
    """验证夏令时切换时刻的桶归属与数据库本地时钟规则一致。

    Args: history_source, archive, case。
    """
    moment, width, expected = case
    zone = "America/New_York"
    point_code = "dst_temperature"
    await archive.write(point_code, [Sample(ts=moment, value_num=12.0)])
    starts = (expected,)
    column = PointColumn(
        key="temperature",
        node_key=archive.node_key(point_code),
        agg="avg",
        source_id=archive.source_id,
        point_code=point_code,
    )
    rows = await history_source.fetch_all(
        *build_bucket_query(
            [column],
            aggs=["avg"],
            window=BucketWindow(starts=starts, interval=width, timezone=zone),
        )
    )
    assert [row["bucket_start"] for row in rows] == [expected]
    assert rows[0]["avg_value"] == 12.0
    assert bucket_start(moment, interval=width, timezone=zone) == expected


@pytest.mark.parametrize("case", ["autumn", "spring", "sparse"])
async def test_delta_uses_the_previous_nonempty_identity_in_real_history(
    history_source: ReadOnlyHistorySource,
    archive: ArchiveWriter,
    case: str,
) -> None:
    """验证增量汇总按前驱非空桶计算跨桶差值。

    Args: history_source, archive, case。
    """
    samples, starts, width = delta_case(case)
    point_code = "dst_counter"
    await archive.write(point_code, samples)
    column = PointColumn(
        key="counter",
        node_key=archive.node_key(point_code),
        agg="delta",
        source_id=archive.source_id,
        point_code=point_code,
    )
    found = await aggregate_cells(
        history_source,
        columns=[column],
        window=BucketWindow(
            starts=starts, interval=width, timezone="America/New_York"
        ),
    )
    assert {
        bucket: row["counter"].value for bucket, row in found.items()
    } == dict.fromkeys(starts, 10.0)


def delta_case(
    case: str,
) -> tuple[list[Sample], tuple[datetime, ...], timedelta]:
    """返回增量汇总测试场景的样本、目标桶起点与桶宽。

    Args: case。
    """
    if case == "autumn":
        day = datetime(2026, 11, 1, tzinfo=UTC)
        readings = [(5, 29, 10.0), (5, 30, 50.0), (6, 29, 40.0)]
        starts, width = (day + timedelta(hours=6, minutes=30),), timedelta(
            minutes=1
        )
    else:
        day = datetime(2026, 3, 8, tzinfo=UTC)
        readings = [(7, 0, 50.0), (7, 58, 40.0)]
        starts, width = (day + timedelta(hours=7, minutes=54),), timedelta(
            minutes=13
        )
        if case == "sparse":
            readings = [
                (6, 50, 10.0),
                (7, 0, 50.0),
                (7, 8, 20.0),
                (7, 21, 40.0),
            ]
            starts = (day + timedelta(hours=7, minutes=7), *starts)
    samples = [
        Sample(ts=day + timedelta(hours=hour, minutes=minute), value_num=value)
        for hour, minute, value in readings
    ]
    return samples, starts, width


@dataclass(frozen=True)
class TransactionHistory:
    """在指定只读会话中执行历史查询的适配器。"""

    session: AsyncSession

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行参数化查询并返回行映射列表。Args: sql, params。"""
        result = await self.session.execute(text(sql), params)
        return [dict(row) for row in result.mappings()]


@pytest.mark.parametrize("session_timezone", ["UTC", "America/New_York"])
@pytest.mark.parametrize(
    "case", ["spring-day", "fall-day", "spring-two-days", "fall-two-days"]
)
async def test_delta_lookback_is_absolute_in_each_database_session_timezone(
    archive: ArchiveWriter, session_timezone: str, case: str
) -> None:
    """验证增量回看上限不受数据库会话时区影响。

    Args: archive, session_timezone, case。
    """
    samples, starts, width, expected = lookback_case(case)
    point_code = "dst_lookback"
    await archive.write(point_code, samples)
    column = PointColumn(
        key="counter",
        node_key=archive.node_key(point_code),
        agg="delta",
        source_id=archive.source_id,
        point_code=point_code,
    )
    async with archive.database.session() as session:
        await session.execute(text("SET TRANSACTION READ ONLY"))
        await session.execute(
            text("SELECT set_config('TimeZone', :timezone, true)"),
            {"timezone": session_timezone},
        )
        found = await aggregate_cells(
            TransactionHistory(session),
            columns=[column],
            window=BucketWindow(
                starts=starts, interval=width, timezone="America/New_York"
            ),
        )
    assert list(found) == [starts[-1]]
    assert found[starts[-1]]["counter"].value == expected


def lookback_case(
    case: str,
) -> tuple[list[Sample], tuple[datetime, ...], timedelta, float | None]:
    """返回不同夏令时跨度下的增量回看测试输入与期望结果。

    Args: case。
    """
    if case == "spring-day":
        target = datetime(2026, 3, 8, 7, tzinfo=UTC)
        previous, width, expected = (
            target - timedelta(days=1),
            timedelta(hours=1),
            10.0,
        )
        starts = (target,)
    elif case == "fall-day":
        target = datetime(2026, 11, 1, 6, tzinfo=UTC)
        previous, width, expected = (
            target - timedelta(hours=25),
            timedelta(hours=1),
            None,
        )
        starts = (target - timedelta(hours=2), target)
    elif case == "spring-two-days":
        target = datetime(2026, 3, 8, 8, tzinfo=UTC)
        previous, width, expected = (
            target - timedelta(hours=47),
            timedelta(hours=2),
            10.0,
        )
        starts = (target,)
    else:
        target = datetime(2026, 11, 2, 9, tzinfo=UTC)
        previous, width, expected = (
            target - timedelta(hours=49),
            timedelta(hours=2),
            None,
        )
        starts = (target - timedelta(hours=2), target)
    samples = [
        Sample(previous + timedelta(minutes=1), 40.0),
        Sample(target + timedelta(minutes=1), 50.0),
    ]
    return samples, starts, width, expected
