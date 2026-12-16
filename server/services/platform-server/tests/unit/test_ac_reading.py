"""取数面的纯逻辑：区间校验、桶档位、游标、指标白名单与列形状校验。

⚠ 这几条写错都不会报错：区间不带时区会让同一个请求在不同机器上取到不同数据，
桶档位挑错只是图变疏或变密，游标解析漏一条路径就是一个 500。
"""

import math
import uuid
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast
from zoneinfo import ZoneInfo

import pytest

from lib.web import CursorParams, decode_cursor, encode_cursor
from platform_server.apps.hvac.datasets import (
    DATASET_RAW_MINUTE,
    DATASETS,
    SOURCE_TIME_COLUMN,
    find_dataset,
    metric_keys,
)
from platform_server.apps.hvac.errors import (
    CursorInvalid,
    MetricUnknown,
    SourceObjectInvalid,
    SourceObjectShapeMismatch,
    TimeRangeInvalid,
)
from platform_server.apps.hvac.schemas import SeriesOptions, TimeWindow
from platform_server.apps.hvac.services import ac_reading_service
from platform_server.apps.hvac.services.ac_data_service import (
    ensure_source_object_matches,
)
from platform_server.apps.hvac.services.ac_reading_service import (
    MAX_SAMPLES_SPAN,
    SampleCursor,
    anchor_of,
    caption_for,
    choose_bucket_minutes,
    ensure_window,
    list_raw_samples,
    list_raw_series,
    to_cursor_page,
    to_sample,
    validated_metrics,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.apps.hvac.services.sessions import Sessions

START = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)
DAY = timedelta(days=1)
# 取数永远按目录里的全部指标列取，用例也照这个口径走
ALL_COLUMNS = metric_keys(find_dataset(DATASET_RAW_MINUTE) or DATASETS[0])


@dataclass
class StubDescriber:
    """只回答「这个对象有哪些列」的假件，并记下被问过的名字。"""

    columns: dict[str, str]
    asked: list[str] = field(default_factory=list)

    async def describe(self, source_object: str) -> dict[str, str]:
        self.asked.append(source_object)
        return self.columns


def window(hours: float) -> TimeWindow:
    """一个从固定起点开始的区间。

    Args: hours。
    """
    return TimeWindow(start=START, end=START + timedelta(hours=hours))


def full_columns() -> dict[str, str]:
    """形状齐备的一个对象的列表。"""
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    columns = {SOURCE_TIME_COLUMN: "datetime"}
    columns.update(dict.fromkeys(metric_keys(dataset), "float"))
    return columns


def assert_window_accepted(hours: float, *, max_span: timedelta) -> None:
    """区间被接受的契约就是「不抛」。

    Args: hours, max_span。
    """
    ensure_window(window(hours), max_span=max_span)


def test_a_well_formed_window_passes() -> None:
    assert_window_accepted(24, max_span=MAX_SAMPLES_SPAN)


def test_a_naive_bound_is_rejected() -> None:
    # ⚠ 不带时区就只能靠猜，而猜错的表现是数据整体平移且两边都不报错
    # ⚠ 这条用例要的就是 naive 入参，它是被拒的那个东西
    naive = TimeWindow(
        start=datetime.fromisoformat("2026-08-12T00:00:00"),
        end=datetime.fromisoformat("2026-08-13T00:00:00"),
    )
    with pytest.raises(TimeRangeInvalid):
        ensure_window(naive, max_span=MAX_SAMPLES_SPAN)


def test_an_inverted_window_is_rejected() -> None:
    inverted = TimeWindow(start=START + DAY, end=START)
    with pytest.raises(TimeRangeInvalid):
        ensure_window(inverted, max_span=MAX_SAMPLES_SPAN)


def test_an_empty_window_is_rejected() -> None:
    with pytest.raises(TimeRangeInvalid):
        ensure_window(TimeWindow(start=START, end=START), max_span=DAY)


def test_a_window_exactly_at_the_cap_is_accepted() -> None:
    assert_window_accepted(
        MAX_SAMPLES_SPAN.total_seconds() / 3600, max_span=MAX_SAMPLES_SPAN
    )


def test_a_window_one_second_over_the_cap_is_rejected() -> None:
    over = TimeWindow(
        start=START, end=START + MAX_SAMPLES_SPAN + timedelta(seconds=1)
    )
    with pytest.raises(TimeRangeInvalid):
        ensure_window(over, max_span=MAX_SAMPLES_SPAN)


@pytest.mark.parametrize(
    ("hours", "max_points", "expected"),
    [
        (1, 1000, 1),
        (24, 1000, 5),
        (24, 100, 15),
        (24 * 30, 1000, 60),
        (24 * 366, 1000, 720),
        (24 * 366, 100, 1440),
    ],
    ids=["hour", "day", "coarse-day", "month", "year", "coarse-year"],
)
def test_the_bucket_is_the_first_tier_that_fits_the_point_budget(
    hours: int, max_points: int, expected: int
) -> None:
    assert choose_bucket_minutes(timedelta(hours=hours), max_points) == expected


def test_a_span_beyond_the_largest_tier_falls_back_to_a_day() -> None:
    assert choose_bucket_minutes(timedelta(days=4000), 100) == 1440


def test_metrics_keep_the_requested_order_and_drop_duplicates() -> None:
    assert validated_metrics(
        "fan_frequency, workshop_temp_avg ,fan_frequency"
    ) == ("fan_frequency", "workshop_temp_avg")


def test_an_unknown_metric_is_rejected() -> None:
    with pytest.raises(MetricUnknown):
        validated_metrics("workshop_temp_avg,room_pressure")


def test_an_empty_metric_list_is_rejected() -> None:
    with pytest.raises(MetricUnknown):
        validated_metrics(" , ")


def test_more_than_eight_metrics_is_rejected() -> None:
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    with pytest.raises(MetricUnknown):
        validated_metrics(",".join(metric_keys(dataset)[:9]))


def test_the_first_page_anchors_on_the_window_start() -> None:
    assert anchor_of(None, window(24)) == SampleCursor(ts=START, skip=0)


def test_a_cursor_anchors_at_exact_timestamp_and_skip_count() -> None:
    cursor = encode_cursor(
        {"ts": "2026-08-12T03:04:00.123456+00:00", "skip": "2"}
    )
    assert anchor_of(cursor, window(24)) == SampleCursor(
        ts=datetime(2026, 8, 12, 3, 4, 0, 123456, tzinfo=UTC),
        skip=2,
    )


def test_a_legacy_timestamp_only_cursor_defaults_skip_to_one() -> None:
    # 旧格式纯时间戳游标不含 skip，兼容解析为同刻已消费 1 行
    cursor = encode_cursor({"ts": "2026-08-12T03:04:00.000Z"})
    assert anchor_of(cursor, window(24)) == SampleCursor(
        ts=datetime(2026, 8, 12, 3, 4, 0, tzinfo=UTC),
        skip=1,
    )


def test_a_cursor_before_window_start_clamps_to_window_start() -> None:
    cursor = encode_cursor({"ts": "2026-08-11T23:59:00+00:00", "skip": "3"})
    assert anchor_of(cursor, window(24)) == SampleCursor(ts=START, skip=0)


@pytest.mark.parametrize(
    "cursor",
    [
        "!!!",
        "bm90IGpzb24gYXQgYWxs",
        encode_cursor({}),
        encode_cursor({"skip": "1"}),
        encode_cursor({"other": "2026-08-12T00:00:00.000Z"}),
        encode_cursor({"ts": "not-a-time"}),
        encode_cursor({"ts": "2026-08-12T00:00:00"}),
    ],
    ids=[
        "not-base64",
        "not-json",
        "empty",
        "missing-ts",
        "wrong-field",
        "not-a-time",
        "naive",
    ],
)
def test_a_malformed_cursor_is_rejected_not_a_500(cursor: str) -> None:
    with pytest.raises(CursorInvalid):
        anchor_of(cursor, window(24))


def rows(count: int) -> list[SourceRow]:
    """`count` 行相隔一分钟的假数据。

    Args: count。
    """
    return [
        SourceRow(
            ts=START + timedelta(minutes=index),
            values={"workshop_temp_avg": 20.5, "fan_frequency": None},
        )
        for index in range(count)
    ]


def test_a_short_page_reports_no_more_and_carries_no_cursor() -> None:
    page = to_cursor_page(rows(2), limit=5, columns=ALL_COLUMNS)
    assert page.has_more is False
    assert page.next is None
    assert len(page.items) == 2


def test_the_extra_row_only_signals_the_next_page() -> None:
    # 多取一行判 has_more，那一行不进 items
    page = to_cursor_page(rows(3), limit=2, columns=ALL_COLUMNS)
    assert page.has_more is True
    assert len(page.items) == 2
    assert decode_cursor(page.next or "") == {
        "ts": "2026-08-12T00:01:00+00:00",
        "skip": "1",
    }


def test_the_cursor_carries_full_precision_timestamp_and_skip_offset() -> None:
    # 游标保留完整精度时刻与同刻偏移，避免重复时间戳或亚秒数据在翻页边界漏行
    page = to_cursor_page(rows(3), limit=2, columns=ALL_COLUMNS)
    assert set(decode_cursor(page.next or "")) == {"ts", "skip"}


def test_an_empty_result_is_an_empty_page() -> None:
    page = to_cursor_page([], limit=5, columns=ALL_COLUMNS)
    assert page.has_more is False
    assert page.next is None
    assert page.items == []


def test_a_null_reading_stays_null_instead_of_becoming_zero() -> None:
    # ⚠ 兄弟项目把 NULL 折成 0，于是数据断档被读成一次停机加一次开机
    sample = to_sample(
        SourceRow(ts=START, values={"fan_frequency": None}), ALL_COLUMNS
    )
    assert sample.fan_frequency is None


def test_a_reading_that_is_present_comes_through_as_a_number() -> None:
    sample = to_sample(
        SourceRow(ts=START, values={"workshop_temp_avg": 23.75}), ALL_COLUMNS
    )
    assert sample.workshop_temp_avg == 23.75


def test_a_column_absent_from_the_row_reads_as_null() -> None:
    sample = to_sample(SourceRow(ts=START, values={}), ALL_COLUMNS)
    assert sample.fan_frequency is None


def test_a_caption_is_matched_by_the_device_suffix() -> None:
    assert caption_for("KTStartData_K01", {"K01": "一车间东"}) == "一车间东"


def test_a_caption_that_cannot_be_matched_is_none() -> None:
    assert caption_for("KTStartData_K09", {"K01": "一车间东"}) is None


async def test_a_shaped_object_passes_the_binding_check() -> None:
    describer = StubDescriber(columns=full_columns())
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    await ensure_source_object_matches(
        describer, source_object="KTStartData_K01", dataset=dataset
    )
    assert describer.asked == ["KTStartData_K01"]


async def test_an_object_the_external_source_lacks_is_rejected() -> None:
    describer = StubDescriber(columns={})
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    with pytest.raises(SourceObjectInvalid):
        await ensure_source_object_matches(
            describer, source_object="KTStartData_K99", dataset=dataset
        )


async def test_an_object_without_the_time_column_is_rejected() -> None:
    # ⚠ 同名前缀下混着几个只有 4 列、没有时间列的非时序视图
    columns = full_columns()
    del columns[SOURCE_TIME_COLUMN]
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    with pytest.raises(SourceObjectShapeMismatch):
        await ensure_source_object_matches(
            StubDescriber(columns=columns),
            source_object="06A699",
            dataset=dataset,
        )


async def test_an_object_missing_one_metric_column_is_rejected() -> None:
    columns = full_columns()
    del columns["fan_frequency"]
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    with pytest.raises(SourceObjectShapeMismatch):
        await ensure_source_object_matches(
            StubDescriber(columns=columns),
            source_object="KTStartData_K01",
            dataset=dataset,
        )


class _DummySessions:
    @asynccontextmanager
    async def session(self) -> AsyncIterator[object]:
        yield object()


@dataclass
class WindowedSqlSource:
    """按 SQL 的 CT 范围、升序与 TOP 语义过滤的内存假源。"""

    rows: list[dict[str, object]]
    bucket_rows: list[dict[str, object]] = field(default_factory=list)
    limits: list[int] = field(default_factory=list)

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        if "DATEADD" in sql:
            return list(self.bucket_rows)
        anchor = params["anchor"]
        range_end = params["range_end"]
        row_limit = params["row_limit"]
        assert isinstance(anchor, datetime)
        assert isinstance(range_end, datetime)
        assert isinstance(row_limit, int)
        self.limits.append(row_limit)
        matched = [
            row
            for row in self.rows
            if isinstance(ct := row.get("CT"), datetime)
            and anchor <= ct < range_end
        ]
        matched.sort(key=lambda item: cast(datetime, item["CT"]))
        return matched[:row_limit]

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        del object_names
        return {}


async def _bind_fake_source(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Sessions, uuid.UUID]:
    async def _resolve(_sessions: Sessions, _unit_id: uuid.UUID) -> str:
        return "KTStartData_K01"

    monkeypatch.setattr(ac_reading_service, "_source_object", _resolve)
    return cast(Sessions, _DummySessions()), uuid.uuid4()


def _local(utc_moment: datetime) -> datetime:
    return utc_moment.astimezone(ZoneInfo("Asia/Shanghai")).replace(tzinfo=None)


def test_to_sample_accepts_decimal_and_drops_bool_and_non_finite() -> None:
    """表格行对 DECIMAL 保留数值，对 bool 与 NaN/Inf 返回 null。"""
    sample = to_sample(
        SourceRow(
            ts=START,
            values={
                "workshop_temp_avg": Decimal("23.75"),
                "workshop_humidity_avg": True,
                "fan_frequency": False,
                "supply_air_temp": math.nan,
                "return_air_temp": Decimal("Infinity"),
            },
        ),
        ALL_COLUMNS,
    )
    assert sample.workshop_temp_avg == 23.75
    assert sample.workshop_humidity_avg is None
    assert sample.fan_frequency is None
    assert sample.supply_air_temp is None
    assert sample.return_air_temp is None


async def test_list_raw_series_normalizes_decimal_bool_and_non_finite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """聚合序列与原始行使用同一数值收敛口径。"""
    sessions, unit_id = await _bind_fake_source(monkeypatch)
    source = WindowedSqlSource(
        rows=[],
        bucket_rows=[
            {
                "bucket_ts": _local(START),
                "workshop_temp_avg": Decimal("22.50"),
                "workshop_humidity_avg": True,
                "fan_frequency": Decimal("NaN"),
            }
        ],
    )
    reader = AcSourceReader(source=source, timezone="Asia/Shanghai")
    series = await list_raw_series(
        sessions,
        reader,
        ac_unit_id=unit_id,
        window=window(1),
        options=SeriesOptions(
            metrics="workshop_temp_avg,workshop_humidity_avg,fan_frequency",
            max_points=100,
        ),
    )
    assert series.points[0].values == {
        "workshop_temp_avg": 22.5,
        "workshop_humidity_avg": None,
        "fan_frequency": None,
    }


async def test_list_raw_samples_walks_duplicate_timestamps_across_many_pages(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """重复 CT 跨越连续多页时完整遍历，不漏行也不重复。"""
    sessions, unit_id = await _bind_fake_source(monkeypatch)
    t0 = START
    t1 = START + timedelta(minutes=1)
    t2 = START + timedelta(minutes=2)
    raw_rows: list[dict[str, object]] = [
        {"CT": _local(t0), "workshop_temp_avg": 20.0},
        {"CT": _local(t1), "workshop_temp_avg": 21.1},
        {"CT": _local(t1), "workshop_temp_avg": 21.2},
        {"CT": _local(t1), "workshop_temp_avg": 21.3},
        {"CT": _local(t1), "workshop_temp_avg": 21.4},
        {"CT": _local(t1), "workshop_temp_avg": 21.5},
        {"CT": _local(t2), "workshop_temp_avg": 22.0},
    ]
    reader = AcSourceReader(
        source=WindowedSqlSource(raw_rows), timezone="Asia/Shanghai"
    )
    collected: list[tuple[datetime, float | None]] = []
    after: str | None = None
    for _ in range(10):
        page = await list_raw_samples(
            sessions,
            reader,
            ac_unit_id=unit_id,
            window=window(1),
            cursor=CursorParams(limit=2, after=after),
        )
        collected.extend(
            (item.ts, item.workshop_temp_avg) for item in page.items
        )
        if not page.has_more:
            assert page.next is None
            break
        assert page.next is not None
        after = page.next
    else:
        pytest.fail("翻页未能终止")

    assert collected == [
        (t0, 20.0),
        (t1, 21.1),
        (t1, 21.2),
        (t1, 21.3),
        (t1, 21.4),
        (t1, 21.5),
        (t2, 22.0),
    ]


async def test_list_raw_samples_walks_subsecond_timestamps_without_loss(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """亚秒与微秒级时间戳翻页不截断、不漏行也不重复。"""
    sessions, unit_id = await _bind_fake_source(monkeypatch)
    moments = [
        START + timedelta(microseconds=100_000),
        START + timedelta(microseconds=250_000),
        START + timedelta(microseconds=250_000),
        START + timedelta(microseconds=500_123),
        START + timedelta(microseconds=999_999),
    ]
    raw_rows: list[dict[str, object]] = [
        {"CT": _local(moment), "workshop_temp_avg": float(index)}
        for index, moment in enumerate(moments)
    ]
    reader = AcSourceReader(
        source=WindowedSqlSource(raw_rows), timezone="Asia/Shanghai"
    )
    collected: list[tuple[datetime, float | None]] = []
    after: str | None = None
    for _ in range(10):
        page = await list_raw_samples(
            sessions,
            reader,
            ac_unit_id=unit_id,
            window=window(1),
            cursor=CursorParams(limit=2, after=after),
        )
        collected.extend(
            (item.ts, item.workshop_temp_avg) for item in page.items
        )
        if not page.has_more:
            break
        after = page.next

    assert collected == [
        (moment, float(index)) for index, moment in enumerate(moments)
    ]


async def test_list_raw_samples_accepts_legacy_timestamp_only_cursor(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """旧格式纯时间戳游标向后兼容，可正常翻到后续行而不漏同秒数据。"""
    sessions, unit_id = await _bind_fake_source(monkeypatch)
    t0 = START + timedelta(minutes=1)
    t_sub = t0 + timedelta(milliseconds=500)
    t1 = START + timedelta(minutes=2)
    raw_rows: list[dict[str, object]] = [
        {"CT": _local(t0), "workshop_temp_avg": 20.0},
        {"CT": _local(t0), "workshop_temp_avg": 20.5},
        {"CT": _local(t_sub), "workshop_temp_avg": 21.0},
        {"CT": _local(t1), "workshop_temp_avg": 22.0},
    ]
    reader = AcSourceReader(
        source=WindowedSqlSource(raw_rows), timezone="Asia/Shanghai"
    )
    legacy_cursor = encode_cursor({"ts": "2026-08-12T00:01:00.000Z"})
    page = await list_raw_samples(
        sessions,
        reader,
        ac_unit_id=unit_id,
        window=window(1),
        cursor=CursorParams(limit=5, after=legacy_cursor),
    )
    assert [(item.ts, item.workshop_temp_avg) for item in page.items] == [
        (t0, 20.5),
        (t_sub, 21.0),
        (t1, 22.0),
    ]
    assert page.has_more is False


async def test_list_raw_samples_does_not_skip_later_rows_if_anchor_deleted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """锚点时刻行在翻页间被删时，只跳过同刻行，不误删更晚时刻的行。"""
    sessions, unit_id = await _bind_fake_source(monkeypatch)
    t1 = START + timedelta(minutes=1)
    t2 = START + timedelta(minutes=2)
    raw_rows: list[dict[str, object]] = [
        {"CT": _local(t2), "workshop_temp_avg": 22.0},
        {"CT": _local(t2 + timedelta(minutes=1)), "workshop_temp_avg": 23.0},
    ]
    reader = AcSourceReader(
        source=WindowedSqlSource(raw_rows), timezone="Asia/Shanghai"
    )
    cursor = encode_cursor({"ts": t1.isoformat(), "skip": "3"})
    page = await list_raw_samples(
        sessions,
        reader,
        ac_unit_id=unit_id,
        window=window(1),
        cursor=CursorParams(limit=5, after=cursor),
    )
    assert [item.workshop_temp_avg for item in page.items] == [22.0, 23.0]


@pytest.mark.parametrize(
    "bad_cursor",
    [
        encode_cursor({"ts": "2026-08-12T00:01:00+00:00", "skip": "0"}),
        encode_cursor({"ts": "2026-08-12T00:01:00+00:00", "skip": "-1"}),
        encode_cursor({"ts": "2026-08-12T00:01:00+00:00", "skip": "+1"}),
        encode_cursor({"ts": "2026-08-12T00:01:00+00:00", "skip": "01"}),
        encode_cursor({"ts": "2026-08-12T00:01:00+00:00", "skip": "abc"}),
        encode_cursor({"ts": "2026-08-12T00:01:00+00:00", "skip": "①"}),
        encode_cursor({"ts": "2026-08-12T00:01:00+00:00", "skip": "10001"}),
        encode_cursor(
            {
                "ts": "2026-08-12T00:01:00+00:00",
                "skip": "1",
                "unexpected": "x",
            }
        ),
    ],
    ids=[
        "skip-zero",
        "skip-negative",
        "skip-plus",
        "skip-leading-zero",
        "skip-alpha",
        "skip-non-ascii-digit",
        "skip-exceeds-cap",
        "extra-field",
    ],
)
async def test_list_raw_samples_rejects_invalid_cursor_skip_and_fields(
    monkeypatch: pytest.MonkeyPatch, bad_cursor: str
) -> None:
    """非法或超上限的 skip 偏移与多余字段一律以 CursorInvalid 拒绝。"""
    sessions, unit_id = await _bind_fake_source(monkeypatch)
    reader = AcSourceReader(
        source=WindowedSqlSource([]), timezone="Asia/Shanghai"
    )
    with pytest.raises(CursorInvalid):
        await list_raw_samples(
            sessions,
            reader,
            ac_unit_id=unit_id,
            window=window(1),
            cursor=CursorParams(limit=10, after=bad_cursor),
        )


async def test_list_raw_samples_returns_empty_when_cursor_passes_window_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """游标锚点已到达或越过区间右端时直接返回空页，不触发外库查询。"""
    sessions, unit_id = await _bind_fake_source(monkeypatch)
    source = WindowedSqlSource(
        [{"CT": _local(START), "workshop_temp_avg": 20.0}]
    )
    reader = AcSourceReader(source=source, timezone="Asia/Shanghai")
    at_end = encode_cursor(
        {"ts": (START + timedelta(hours=1)).isoformat(), "skip": "1"}
    )
    page = await list_raw_samples(
        sessions,
        reader,
        ac_unit_id=unit_id,
        window=window(1),
        cursor=CursorParams(limit=10, after=at_end),
    )
    assert page.items == []
    assert page.has_more is False
    assert page.next is None
    assert source.limits == []
