"""验证 TDengine 点位历史三档分桶、单多点查询与结构化聚合核心契约。"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from typing import cast
from zoneinfo import ZoneInfo

import pytest

from lib.db import (
    AsyncTdengineClient,
    TdengineError,
    TdengineErrorKind,
)
from lib.web import CursorParams
from platform_server.apps.collect.crud import (
    HistoryCursor,
    HistoryWindow,
    PointRef,
)
from platform_server.apps.collect.errors import HistoryUnavailable
from platform_server.apps.collect.schemas import AggregateIn
from platform_server.apps.collect.services import (
    StructuredHistoryReader,
    TdengineHistorySource,
    history_service,
    tdengine_history_agg,
)
from platform_server.apps.collect.services.tdengine_buckets import (
    BucketAccumulator,
    align_timescale_bucket,
    align_wall_bucket,
    interval_to_us,
    month_slices,
    native_interval_clause,
    offset_spans,
    plan_bucket_slices,
)
from platform_server.apps.dataset.services.bucket_grid import BucketGrid
from timeseries import point_subtable_name
from unit.collect_fakes import FakeHistorySource

SOURCE_A = uuid.UUID("0192f0c0-0000-7000-8000-00000000a001")  # 测试数据源甲
SOURCE_B = uuid.UUID("0192f0c0-0000-7000-8000-00000000a002")  # 测试数据源乙
SHANGHAI = "Asia/Shanghai"  # 固定偏移东八区
NEW_YORK = "America/New_York"  # 含夏令时跳变时区


def _project_select_rows(
    sql: str, rows: list[dict[str, object]]
) -> tuple[tuple[str, ...], list[tuple[object, ...]]]:
    """按 SQL 的 SELECT 列清单将字典行投影为位置元组序列。Args: sql, rows。"""
    select_part = sql[len("SELECT ") : sql.index(" FROM ")]
    columns: list[str] = []
    depth = 0
    token_start = 0
    raw_items: list[str] = []
    for index, char in enumerate(select_part):
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        elif char == "," and depth == 0:
            raw_items.append(select_part[token_start:index].strip())
            token_start = index + 1
    raw_items.append(select_part[token_start:].strip())
    for item in raw_items:
        if item.upper().startswith("LAST_ROW(") and item.endswith(")"):
            inner = item[len("LAST_ROW(") : -1]
            columns.extend(
                f"last_row({part.strip()})" for part in inner.split(",")
            )
        elif " AS " in item:
            columns.append(item.rsplit(" AS ", 1)[1].strip())
        else:
            columns.append(item.strip())
    projected = [
        tuple(
            row.get(
                name,
                row.get(name.removeprefix("last_row(").removesuffix(")")),
            )
            for name in columns
        )
        for row in rows
    ]
    return tuple(columns), projected


class _FakeTdengineClient:
    """按顺序记录查询 SQL 并按处理器产出结果的轻量 TDengine 客户端桩。"""

    def __init__(
        self,
        handler: Callable[[str], list[dict[str, object]]] | None = None,
    ) -> None:
        """初始化客户端替身与查询处理器。Args: handler。"""
        self._handler = handler or (lambda _sql: [])
        self.queries: list[str] = []

    async def query_rows(
        self, sql: str, *, timeout_s: float | None = None
    ) -> tuple[tuple[str, ...], list[tuple[object, ...]]]:
        """记录 SQL 并返回投影后的列名与位置元组行。Args: sql, timeout_s。"""
        del timeout_s
        self.queries.append(sql)
        return _project_select_rows(sql, self._handler(sql))

    async def query(
        self, sql: str, *, timeout_s: float | None = None
    ) -> list[dict[str, object]]:
        """记录 SQL 并返回处理结果。Args: sql, timeout_s。"""
        del timeout_s
        self.queries.append(sql)
        return self._handler(sql)


def _source_with(
    handler: Callable[[str], list[dict[str, object]]] | None = None,
) -> tuple[TdengineHistorySource, _FakeTdengineClient]:
    """构造绑定客户端替身的 TDengine 历史数据源。Args: handler。"""
    client = _FakeTdengineClient(handler)
    return TdengineHistorySource(cast("AsyncTdengineClient", client)), client


@pytest.mark.parametrize(
    ("interval_ms", "timezone_name", "expected_iso"),
    [
        (1_000, SHANGHAI, "2026-08-24T03:17:43+00:00"),
        (7_000, SHANGHAI, "2026-08-24T03:17:43+00:00"),
        (11_000, SHANGHAI, "2026-08-24T03:17:33+00:00"),
        (90_000, SHANGHAI, "2026-08-24T03:16:30+00:00"),
        (420_000, SHANGHAI, "2026-08-24T03:12:00+00:00"),
        (3_600_000, SHANGHAI, "2026-08-24T03:00:00+00:00"),
        (25_200_000, SHANGHAI, "2026-08-23T23:00:00+00:00"),
        (86_400_000, SHANGHAI, "2026-08-23T16:00:00+00:00"),
        (420_000, "UTC", "2026-08-24T03:16:00+00:00"),
        (86_400_000, NEW_YORK, "2026-08-23T04:00:00+00:00"),
    ],
)
def test_native_interval_and_wall_alignment_match_bucket_grid(
    interval_ms: int, timezone_name: str, expected_iso: str
) -> None:
    """验证十组周期与时区组合的原生偏移公式与墙钟对齐逐微秒等价。

    Args: interval_ms, timezone_name, expected_iso。
    """
    moment = datetime(2026, 8, 24, 3, 17, 43, 512_000, tzinfo=UTC)
    interval = timedelta(milliseconds=interval_ms)
    zone = ZoneInfo(timezone_name)
    aligned = align_wall_bucket(moment, interval, zone)
    assert aligned.isoformat() == expected_iso
    assert aligned == BucketGrid(interval, timezone_name).align(moment)

    offset = moment.astimezone(zone).utcoffset()
    assert offset is not None
    clause = native_interval_clause(interval, offset)
    assert clause.startswith(f"INTERVAL({interval_to_us(interval)}u")


def test_bucket_planner_splits_constant_dst_and_month_windows() -> None:
    """验证三档分桶规划覆盖固定偏移、春秋夏令时跳变与自然月界切分。"""
    shanghai = ZoneInfo(SHANGHAI)
    new_york = ZoneInfo(NEW_YORK)

    assert (
        plan_bucket_slices(
            datetime(2026, 8, 1, tzinfo=UTC),
            datetime(2026, 8, 1, tzinfo=UTC),
            timedelta(hours=1),
            shanghai,
        )
        == ()
    )
    assert (
        offset_spans(
            datetime(2026, 8, 2, tzinfo=UTC),
            datetime(2026, 8, 1, tzinfo=UTC),
            shanghai,
        )
        == ()
    )
    with pytest.raises(ValueError, match="大于零"):
        interval_to_us(timedelta(0))

    fixed = plan_bucket_slices(
        datetime(2026, 8, 1, tzinfo=UTC),
        datetime(2026, 8, 2, tzinfo=UTC),
        timedelta(minutes=7),
        shanghai,
    )
    assert len(fixed) == 1
    assert fixed[0].is_native is True
    assert fixed[0].offset == timedelta(hours=8)

    spring = plan_bucket_slices(
        datetime(2026, 3, 7, 0, 0, tzinfo=UTC),
        datetime(2026, 3, 10, 0, 0, tzinfo=UTC),
        timedelta(hours=1),
        new_york,
    )
    assert [item.is_native for item in spring] == [True, False, True]
    assert spring[0].offset == timedelta(hours=-5)
    assert spring[2].offset == timedelta(hours=-4)

    gap_only = plan_bucket_slices(
        datetime(2026, 3, 8, 7, 0, tzinfo=UTC),
        datetime(2026, 3, 8, 7, 1, tzinfo=UTC),
        timedelta(seconds=11),
        new_york,
    )
    assert len(gap_only) == 1
    assert gap_only[0].is_native is False
    assert align_wall_bucket(
        datetime(2026, 3, 8, 7, 0, tzinfo=UTC),
        timedelta(seconds=11),
        new_york,
    ) == datetime(2026, 3, 8, 7, 59, 50, tzinfo=UTC)
    assert align_wall_bucket(
        datetime(2026, 11, 1, 5, 45, tzinfo=UTC),
        timedelta(seconds=1),
        new_york,
    ) == datetime(2026, 11, 1, 6, 45, tzinfo=UTC)

    months = month_slices(
        datetime(2025, 12, 15, 0, 0, tzinfo=UTC),
        datetime(2026, 2, 10, 0, 0, tzinfo=UTC),
        shanghai,
    )
    assert [item.bucket_ts for item in months] == [
        datetime(2025, 11, 30, 16, 0, tzinfo=UTC),
        datetime(2025, 12, 31, 16, 0, tzinfo=UTC),
        datetime(2026, 1, 31, 16, 0, tzinfo=UTC),
    ]
    assert (
        month_slices(
            datetime(2026, 2, 1, tzinfo=UTC),
            datetime(2026, 2, 1, tzinfo=UTC),
            shanghai,
        )
        == ()
    )


def test_bucket_accumulator_merges_ordered_segments_exact() -> None:
    """验证八档代数幺半群累加器在有序合并后保持全部统计量精确。"""
    first = BucketAccumulator()
    first.fold_sample(None, '"init"')
    first.fold_sample(10.0, None)
    second = BucketAccumulator()
    second.fold_sample(4.0, None)
    second.fold_sample(25.0, '"tail"')
    first.merge_ordered(second)

    assert first.total_count == 4
    assert first.num_count == 3
    assert first.text_count == 2
    assert first.num_min == 4.0
    assert first.num_max == 25.0
    assert first.numeric_sum() == 39.0
    assert first.average() == 13.0
    assert first.first_num == 10.0
    assert first.last_num == 25.0
    assert first.in_bucket_delta() == 15.0
    assert first.first_text == '"init"'
    assert first.last_text == '"tail"'

    head_empty = BucketAccumulator()
    head_empty.merge_ordered(second)
    assert head_empty.first_num == 4.0
    assert head_empty.first_text == '"tail"'

    empty = BucketAccumulator()
    assert empty.average() is None
    assert empty.numeric_sum() is None
    assert empty.in_bucket_delta() is None


async def test_read_latest_and_latest_many_optimize_single_and_batch() -> None:
    """验证单点直查子表 LAST_ROW、多点超级表分片批查与缺表优雅空返。"""
    tb_a = point_subtable_name(SOURCE_A, "Temp1")
    tb_b = point_subtable_name(SOURCE_B, "temp1")

    def handler(sql: str) -> list[dict[str, object]]:
        """按子表或超级表 SQL 返回预设最新行。Args: sql。"""
        if f"FROM `{tb_a}`" in sql:
            return [
                {
                    "last_row(ts)": "2026-08-24 03:00:00.123456 UTC",
                    "last_row(value_num)": 23.5,
                    "last_row(value_text)": None,
                    "last_row(quality)": "good",
                }
            ]
        if f"FROM `{tb_b}`" in sql:
            raise TdengineError(
                "Table does not exist [0x2603]",
                kind=TdengineErrorKind.TABLE_NOT_FOUND,
                vendor_code=0x2603,
            )
        if "PARTITION BY tbname" in sql:
            return [
                {
                    "tbname": tb_a,
                    "last_row(ts)": "2026-08-24 03:00:00 UTC",
                    "last_row(value_num)": 24.0,
                    "last_row(value_text)": None,
                    "last_row(quality)": "good",
                }
            ]
        return []

    source, client = _source_with(handler)
    assert isinstance(source, StructuredHistoryReader)

    row_a = await source.read_latest(PointRef(SOURCE_A, "Temp1"))
    assert row_a is not None
    assert row_a["value_num"] == 23.5
    assert row_a["ts"] == datetime(2026, 8, 24, 3, 0, 0, 123456, tzinfo=UTC)
    assert f"FROM `{tb_a}`" in client.queries[0]

    assert await source.read_latest(PointRef(SOURCE_B, "temp1")) is None
    assert await source.read_latest_many([]) == {}
    assert (
        SOURCE_A,
        "Temp1",
    ) in await source.read_latest_many([PointRef(SOURCE_A, "Temp1")])
    assert await source.read_latest_many([PointRef(SOURCE_B, "temp1")]) == {}

    batch = await source.read_latest_many(
        [
            PointRef(SOURCE_A, "Temp1"),
            PointRef(SOURCE_B, "temp1"),
            PointRef(SOURCE_A, "Temp1"),
        ]
    )
    assert set(batch) == {(SOURCE_A, "Temp1")}
    assert "PARTITION BY tbname" in client.queries[-1]

    with pytest.raises(HistoryUnavailable):
        await source.fetch_all("SELECT 1", {})

    def broken(_sql: str) -> list[dict[str, object]]:
        """模拟底层连接故障。Args: _sql。"""
        raise TdengineError(
            "connection refused [0xE001]",
            kind=TdengineErrorKind.CONNECTION,
            vendor_code=0xE001,
        )

    broken_source, _ = _source_with(broken)
    with pytest.raises(HistoryUnavailable):
        await broken_source.read_latest(PointRef(SOURCE_A, "Temp1"))


async def test_read_range_cursor_chunk_merge_and_latest_records(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单点直查、多点分片合并排序游标分页与批量最新接口回退。

    Args: monkeypatch。
    """
    t0 = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)
    t1 = t0 + timedelta(minutes=1)
    t2 = t0 + timedelta(minutes=2)
    tb_a = point_subtable_name(SOURCE_A, "p1")

    def handler(sql: str) -> list[dict[str, object]]:
        """按子表与分片查询返回模拟样本。Args: sql。"""
        if f"FROM `{tb_a}`" in sql:
            return [
                {
                    "ts": t0.isoformat(),
                    "value_num": 1.0,
                    "value_text": None,
                    "quality": "good",
                },
                {
                    "ts": t1.isoformat(),
                    "value_num": 2.0,
                    "value_text": None,
                    "quality": "good",
                },
                {
                    "ts": t2.isoformat(),
                    "value_num": 3.0,
                    "value_text": None,
                    "quality": "good",
                },
            ]
        if tb_a in sql:
            return [
                {
                    "source_id": str(SOURCE_A),
                    "point_code": "p1",
                    "ts": t1.isoformat(),
                    "value_num": 2.0,
                    "value_text": None,
                    "quality": "good",
                }
            ]
        return [
            {
                "source_id": str(SOURCE_B),
                "point_code": "p2",
                "ts": t0.isoformat(),
                "value_num": 1.0,
                "value_text": None,
                "quality": "good",
            }
        ]

    source, client = _source_with(handler)
    query = history_service.build_query(
        node_keys=[f"{SOURCE_A}:p1"],
        range_start=t0,
        range_end=t0 + timedelta(hours=1),
    )
    page = await history_service.read_history(
        source, query=query, page=CursorParams(limit=2, after=None)
    )
    assert len(page.items) == 2
    assert page.has_more is True
    assert page.next is not None
    assert f"FROM `{tb_a}`" in client.queries[0]

    await history_service.read_history(
        source, query=query, page=CursorParams(limit=2, after=page.next)
    )
    assert "ts >" in client.queries[-1]

    monkeypatch.setattr(tdengine_history_agg, "SUBTABLE_CHUNK_SIZE", 1)
    multi_rows = await source.read_range(
        HistoryWindow(
            points=(PointRef(SOURCE_A, "p1"), PointRef(SOURCE_B, "p2")),
            range_start=t0,
            range_end=t0 + timedelta(hours=1),
            row_limit=10,
        ),
        HistoryCursor(ts=t0, source_id=str(SOURCE_A), point_code="p1"),
    )
    assert [row["point_code"] for row in multi_rows] == ["p2", "p1"]
    assert (
        await source.read_range(
            HistoryWindow(
                points=(PointRef(SOURCE_A, "p1"),),
                range_start=t1,
                range_end=t0,
                row_limit=10,
            ),
            None,
        )
        == []
    )

    fallback_rows = [
        {
            "source_id": SOURCE_A,
            "point_code": "p1",
            "ts": t0,
            "value_num": 9.5,
            "value_text": None,
            "quality": "good",
        }
    ]
    legacy_source = FakeHistorySource(rows=fallback_rows)
    legacy_batch = await history_service.latest_records(
        legacy_source, [f"{SOURCE_A}:p1", f"{SOURCE_A}:p1"]
    )
    assert legacy_batch[f"{SOURCE_A}:p1"].value == 9.5
    assert await history_service.latest_records(legacy_source, []) == {}


async def test_aggregate_buckets_native_dst_and_dirty_paging(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单多点原生下推与夏令时脏段多页扫描样本归并。

    Args: monkeypatch。
    """
    t0 = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)
    tb_a = point_subtable_name(SOURCE_A, "p1")
    dirty_calls = 0

    def handler(sql: str) -> list[dict[str, object]]:
        """模拟单点原生、多点原生以及夏令时边界多页样本查询。Args: sql。"""
        nonlocal dirty_calls
        if "INTERVAL(" in sql and f"FROM `{tb_a}`" in sql:
            return [
                {
                    "bucket_start": "2026-08-24 00:00:00 UTC",
                    "bucket_value": 15.0,
                    "sample_count": 2,
                    "total_count": 2,
                    "num_count": 2,
                    "text_count": 0,
                    "num_sum": 30.0,
                    "num_min": 10.0,
                    "num_max": 20.0,
                    "first_num": 10.0,
                    "last_num": 20.0,
                    "first_text": None,
                    "last_text": None,
                }
            ]
        if "PARTITION BY tbname" in sql and "INTERVAL(" in sql:
            return [
                {
                    "tbname": tb_a,
                    "bucket_start": "2026-08-24 00:00:00 UTC",
                    "bucket_value": 20.0,
                    "sample_count": 1,
                }
            ]
        dirty_calls += 1
        if dirty_calls == 1:
            return [
                {
                    "ts": "2026-03-08 06:15:00 UTC",
                    "value_num": 10.0,
                    "value_text": None,
                    "quality": "good",
                }
            ]
        return []

    source, _ = _source_with(handler)
    single_out = await history_service.aggregate_history(
        source,
        payload=AggregateIn(
            node_keys=[f"{SOURCE_A}:p1"],
            range_start=t0,
            range_end=t0 + timedelta(hours=2),
            interval="1h",
            aggregate="avg",
            timezone=SHANGHAI,
        ),
        default_timezone=SHANGHAI,
    )
    assert single_out.items[0].value == 15.0

    multi_out = await history_service.aggregate_history(
        source,
        payload=AggregateIn(
            node_keys=[f"{SOURCE_A}:p1", f"{SOURCE_B}:p2"],
            range_start=t0,
            range_end=t0 + timedelta(hours=2),
            interval="1h",
            aggregate="max",
            timezone=SHANGHAI,
        ),
        default_timezone=SHANGHAI,
    )
    assert multi_out.items[0].value == 20.0

    monkeypatch.setattr(tdengine_history_agg, "DIRTY_SCAN_PAGE_ROWS", 1)
    dst_out = await source.aggregate_buckets(
        HistoryWindow(
            points=(PointRef(SOURCE_A, "p1"),),
            range_start=datetime(2026, 3, 8, 6, 0, tzinfo=UTC),
            range_end=datetime(2026, 3, 8, 8, 0, tzinfo=UTC),
            row_limit=20,
        ),
        aggregate="sum",
        interval=timedelta(minutes=45),
        timezone=NEW_YORK,
    )
    assert dirty_calls == 2
    assert dst_out[0]["bucket_value"] == 10.0

    with pytest.raises(ValueError, match="不支持的聚合口径"):
        await source.aggregate_buckets(
            HistoryWindow(
                points=(PointRef(SOURCE_A, "p1"),),
                range_start=t0,
                range_end=t0 + timedelta(hours=1),
                row_limit=10,
            ),
            aggregate="median",
            interval=timedelta(hours=1),
            timezone=SHANGHAI,
        )


async def test_timescale_tz_dst_preserves_repeated_hour_and_buckets() -> None:
    """验证三参时区分桶在纽约秋冬夏令时不折叠重复小时且与墙钟网格解耦。"""
    new_york = ZoneInfo(NEW_YORK)
    kolkata = ZoneInfo("Asia/Kolkata")

    autumn_start = datetime(2026, 11, 1, 4, 0, tzinfo=UTC)
    autumn_end = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)
    slices_15m = plan_bucket_slices(
        autumn_start,
        autumn_end,
        timedelta(minutes=15),
        new_york,
        mode="timescale_tz",
    )
    assert len(slices_15m) == 1
    assert slices_15m[0].is_native is True

    slices_1h = plan_bucket_slices(
        autumn_start,
        autumn_end,
        timedelta(hours=1),
        new_york,
        mode="timescale_tz",
    )
    assert len(slices_1h) == 1
    assert slices_1h[0].is_native is True

    slices_1d = plan_bucket_slices(
        datetime(2026, 10, 31, 0, 0, tzinfo=UTC),
        datetime(2026, 11, 3, 0, 0, tzinfo=UTC),
        timedelta(days=1),
        new_york,
        mode="timescale_tz",
    )
    assert any(not item.is_native for item in slices_1d)

    assert align_timescale_bucket(
        datetime(2026, 11, 1, 5, 15, tzinfo=UTC),
        timedelta(minutes=15),
        new_york,
    ) == datetime(2026, 11, 1, 5, 15, tzinfo=UTC)
    assert align_timescale_bucket(
        datetime(2026, 11, 1, 6, 15, tzinfo=UTC),
        timedelta(minutes=15),
        new_york,
    ) == datetime(2026, 11, 1, 6, 15, tzinfo=UTC)
    assert align_timescale_bucket(
        datetime(2026, 11, 1, 5, 30, tzinfo=UTC),
        timedelta(minutes=45),
        new_york,
    ) == datetime(2026, 11, 1, 5, 0, tzinfo=UTC)
    assert align_timescale_bucket(
        datetime(2026, 11, 1, 6, 0, tzinfo=UTC),
        timedelta(minutes=45),
        new_york,
    ) == datetime(2026, 11, 1, 4, 45, tzinfo=UTC)
    assert align_timescale_bucket(
        datetime(2026, 3, 8, 7, 0, tzinfo=UTC),
        timedelta(minutes=40),
        new_york,
    ) == datetime(2026, 3, 8, 7, 0, tzinfo=UTC)
    assert align_timescale_bucket(
        datetime(2026, 11, 2, 4, 59, 59, tzinfo=UTC),
        timedelta(days=1),
        new_york,
    ) == datetime(2026, 11, 1, 4, 0, tzinfo=UTC)
    assert align_timescale_bucket(
        datetime(2026, 6, 15, 0, 0, tzinfo=UTC),
        timedelta(hours=1),
        kolkata,
    ) == datetime(2026, 6, 14, 23, 30, tzinfo=UTC)
    assert align_wall_bucket(
        datetime(2026, 11, 1, 5, 15, tzinfo=UTC),
        timedelta(hours=1),
        new_york,
    ) == datetime(2026, 11, 1, 6, 0, tzinfo=UTC)

    expected_15m = [
        autumn_start + timedelta(minutes=15 * step) for step in range(20)
    ]

    def autumn_handler(sql: str) -> list[dict[str, object]]:
        """响应纽约秋季夏令时原生 INTERVAL 聚合查询。Args: sql。"""
        assert "INTERVAL(900000000u)" in sql
        return [
            {
                "bucket_start": stamp.isoformat(),
                "bucket_value": float(index + 1),
                "sample_count": 1,
            }
            for index, stamp in enumerate(expected_15m)
        ]

    source, _ = _source_with(autumn_handler)
    autumn_out = await history_service.aggregate_history(
        source,
        payload=AggregateIn(
            node_keys=[f"{SOURCE_A}:p1"],
            range_start=autumn_start,
            range_end=autumn_end,
            interval="15m",
            aggregate="avg",
            timezone=NEW_YORK,
        ),
        default_timezone=NEW_YORK,
    )
    assert len(autumn_out.items) == 20
    assert [item.bucket_start for item in autumn_out.items] == expected_15m


def test_structured_history_reader_protocol_surface() -> None:
    """验证 TdengineHistorySource 满足结构化协议且可经公开面识别。"""
    source, _ = _source_with()
    assert isinstance(source, StructuredHistoryReader)
    assert not isinstance(FakeHistorySource(), StructuredHistoryReader)
    assert isinstance(
        cast("Sequence[PointRef]", (PointRef(SOURCE_A, "p1"),)), Sequence
    )
