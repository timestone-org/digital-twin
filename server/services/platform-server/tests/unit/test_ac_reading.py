"""空调取数服务区间校验、桶档位、游标、指标白名单与列形状校验单元测试。"""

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

START = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)  # 单测固定起始时刻
DAY = timedelta(days=1)  # 单日时间跨度常量
# 取数永远按目录里的全部指标列取，用例也照这个口径走
ALL_COLUMNS = metric_keys(find_dataset(DATASET_RAW_MINUTE) or DATASETS[0])


@dataclass
class StubDescriber:
    """只回答「这个对象有哪些列」的假件，并记下被问过的名字。"""

    columns: dict[str, str]
    asked: list[str] = field(default_factory=list)

    async def describe(self, source_object: str) -> dict[str, str]:
        """记录对象名并返回预设列定义。Args: source_object。"""
        self.asked.append(source_object)
        return self.columns


def window(hours: float) -> TimeWindow:
    """返回从固定起点开始的测试区间。Args: hours。"""
    return TimeWindow(start=START, end=START + timedelta(hours=hours))


def full_columns() -> dict[str, str]:
    """形状齐备的一个对象的列表。"""
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    columns = {SOURCE_TIME_COLUMN: "datetime"}
    columns.update(dict.fromkeys(metric_keys(dataset), "float"))
    return columns


def assert_window_accepted(hours: float, *, max_span: timedelta) -> None:
    """断言指定小时跨度的区间通过校验。Args: hours, max_span。"""
    ensure_window(window(hours), max_span=max_span)


def test_a_well_formed_window_passes() -> None:
    """验证合法时间区间通过校验。"""
    assert_window_accepted(24, max_span=MAX_SAMPLES_SPAN)


def test_a_naive_bound_is_rejected() -> None:
    """验证缺少时区的时间边界被拒绝。"""
    naive = TimeWindow(
        start=datetime.fromisoformat("2026-08-12T00:00:00"),
        end=datetime.fromisoformat("2026-08-13T00:00:00"),
    )
    with pytest.raises(TimeRangeInvalid):
        ensure_window(naive, max_span=MAX_SAMPLES_SPAN)


def test_an_inverted_window_is_rejected() -> None:
    """验证起止倒置的时间区间被拒绝。"""
    inverted = TimeWindow(start=START + DAY, end=START)
    with pytest.raises(TimeRangeInvalid):
        ensure_window(inverted, max_span=MAX_SAMPLES_SPAN)


def test_an_empty_window_is_rejected() -> None:
    """验证零长度时间区间被拒绝。"""
    with pytest.raises(TimeRangeInvalid):
        ensure_window(TimeWindow(start=START, end=START), max_span=DAY)


def test_a_window_exactly_at_the_cap_is_accepted() -> None:
    """验证恰好达到跨度上限的时间区间被接受。"""
    assert_window_accepted(
        MAX_SAMPLES_SPAN.total_seconds() / 3600, max_span=MAX_SAMPLES_SPAN
    )


def test_a_window_one_second_over_the_cap_is_rejected() -> None:
    """验证超过跨度上限一秒的时间区间被拒绝。"""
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
    """验证选中满足点数上限的首个桶档位。Args: hours, max_points, expected。"""
    assert choose_bucket_minutes(timedelta(hours=hours), max_points) == expected


def test_a_span_beyond_the_largest_tier_falls_back_to_a_day() -> None:
    """验证超出最大档位跨度时回退至日粒度桶。"""
    assert choose_bucket_minutes(timedelta(days=4000), 100) == 1440


def test_metrics_keep_the_requested_order_and_drop_duplicates() -> None:
    """验证指标校验去重并保持请求顺序。"""
    assert validated_metrics(
        "fan_frequency, workshop_temp_avg ,fan_frequency"
    ) == ("fan_frequency", "workshop_temp_avg")


def test_an_unknown_metric_is_rejected() -> None:
    """验证未知指标名被拒绝。"""
    with pytest.raises(MetricUnknown):
        validated_metrics("workshop_temp_avg,room_pressure")


def test_an_empty_metric_list_is_rejected() -> None:
    """验证空指标列表被拒绝。"""
    with pytest.raises(MetricUnknown):
        validated_metrics(" , ")


def test_more_than_eight_metrics_is_rejected() -> None:
    """验证超过八个指标的请求被拒绝。"""
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    with pytest.raises(MetricUnknown):
        validated_metrics(",".join(metric_keys(dataset)[:9]))


def test_the_first_page_anchors_on_the_window_start() -> None:
    """验证首页锚定在区间起点且偏移为零。"""
    assert anchor_of(None, window(24)) == SampleCursor(ts=START, skip=0)


def test_a_cursor_anchors_at_exact_timestamp_and_skip_count() -> None:
    """验证游标解析保留精确时刻与跳过计数。"""
    cursor = encode_cursor(
        {"ts": "2026-08-12T03:04:00.123456+00:00", "skip": "2"}
    )
    assert anchor_of(cursor, window(24)) == SampleCursor(
        ts=datetime(2026, 8, 12, 3, 4, 0, 123456, tzinfo=UTC),
        skip=2,
    )


def test_a_legacy_timestamp_only_cursor_defaults_skip_to_one() -> None:
    """验证旧格式纯时间戳游标默认跳过偏移为一。"""
    cursor = encode_cursor({"ts": "2026-08-12T03:04:00.000Z"})
    assert anchor_of(cursor, window(24)) == SampleCursor(
        ts=datetime(2026, 8, 12, 3, 4, 0, tzinfo=UTC),
        skip=1,
    )


def test_a_cursor_before_window_start_clamps_to_window_start() -> None:
    """验证早于区间起点的游标被钳制至起点。"""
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
    """验证畸形游标以业务异常拒绝。Args: cursor。"""
    with pytest.raises(CursorInvalid):
        anchor_of(cursor, window(24))


def rows(count: int) -> list[SourceRow]:
    """生成指定行数、间隔一分钟的测试数据行。Args: count。"""
    return [
        SourceRow(
            ts=START + timedelta(minutes=index),
            values={"workshop_temp_avg": 20.5, "fan_frequency": None},
        )
        for index in range(count)
    ]


def test_a_short_page_reports_no_more_and_carries_no_cursor() -> None:
    """验证不足一页的结果标记无后续且游标为空。"""
    page = to_cursor_page(rows(2), limit=5, columns=ALL_COLUMNS)
    assert page.has_more is False
    assert page.next is None
    assert len(page.items) == 2


def test_the_extra_row_only_signals_the_next_page() -> None:
    """验证多出的一行仅用于判定翻页而不进入结果集。"""
    page = to_cursor_page(rows(3), limit=2, columns=ALL_COLUMNS)
    assert page.has_more is True
    assert len(page.items) == 2
    assert decode_cursor(page.next or "") == {
        "ts": "2026-08-12T00:01:00+00:00",
        "skip": "1",
    }


def test_the_cursor_carries_full_precision_timestamp_and_skip_offset() -> None:
    """验证翻页游标包含完整时间戳与跳过偏移字段。"""
    page = to_cursor_page(rows(3), limit=2, columns=ALL_COLUMNS)
    assert set(decode_cursor(page.next or "")) == {"ts", "skip"}


def test_an_empty_result_is_an_empty_page() -> None:
    """验证空输入生成无后续的空分页。"""
    page = to_cursor_page([], limit=5, columns=ALL_COLUMNS)
    assert page.has_more is False
    assert page.next is None
    assert page.items == []


def test_a_null_reading_stays_null_instead_of_becoming_zero() -> None:
    """验证空读数保持缺失而非转为零值。"""
    sample = to_sample(
        SourceRow(ts=START, values={"fan_frequency": None}), ALL_COLUMNS
    )
    assert sample.fan_frequency is None


def test_a_reading_that_is_present_comes_through_as_a_number() -> None:
    """验证有效数值读数原样透传为数值。"""
    sample = to_sample(
        SourceRow(ts=START, values={"workshop_temp_avg": 23.75}), ALL_COLUMNS
    )
    assert sample.workshop_temp_avg == 23.75


def test_a_column_absent_from_the_row_reads_as_null() -> None:
    """验证行中缺失的列读作空值。"""
    sample = to_sample(SourceRow(ts=START, values={}), ALL_COLUMNS)
    assert sample.fan_frequency is None


def test_a_caption_is_matched_by_the_device_suffix() -> None:
    """验证按设备后缀匹配对象显示名。"""
    assert caption_for("KTStartData_K01", {"K01": "一车间东"}) == "一车间东"


def test_a_caption_that_cannot_be_matched_is_none() -> None:
    """验证未匹配到设备后缀时显示名为空。"""
    assert caption_for("KTStartData_K09", {"K01": "一车间东"}) is None


async def test_a_shaped_object_passes_the_binding_check() -> None:
    """验证列形状齐全的对象通过绑定校验。"""
    describer = StubDescriber(columns=full_columns())
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    await ensure_source_object_matches(
        describer, source_object="KTStartData_K01", dataset=dataset
    )
    assert describer.asked == ["KTStartData_K01"]


async def test_an_object_the_external_source_lacks_is_rejected() -> None:
    """验证外库不存在的对象被拒绝。"""
    describer = StubDescriber(columns={})
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    with pytest.raises(SourceObjectInvalid):
        await ensure_source_object_matches(
            describer, source_object="KTStartData_K99", dataset=dataset
        )


async def test_an_object_without_the_time_column_is_rejected() -> None:
    """验证缺少时间列的对象被判定为形状不匹配。"""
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
    """验证缺少任一指标列的对象被判定为形状不匹配。"""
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
    """提供空会话上下文的测试桩。"""

    @asynccontextmanager
    async def session(self) -> AsyncIterator[object]:
        """进入一次空会话上下文。"""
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
        """按窗口与行数上限返回模拟查询行。Args: sql, params。"""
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
        """返回空的列结构映射。Args: object_names。"""
        del object_names
        return {}


async def _bind_fake_source(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Sessions, uuid.UUID]:
    """注入模拟数据源绑定并返回会话与机组标识。Args: monkeypatch。"""

    async def _resolve(_sessions: Sessions, _unit_id: uuid.UUID) -> str:
        """返回固定外库对象名。Args: _sessions, _unit_id。"""
        return "KTStartData_K01"

    monkeypatch.setattr(ac_reading_service, "_source_object", _resolve)
    return cast(Sessions, _DummySessions()), uuid.uuid4()


def _local(utc_moment: datetime) -> datetime:
    """将 UTC 时刻转为上海无时区本地时刻。Args: utc_moment。"""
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
    """聚合序列与原始行使用同一数值收敛口径。Args: monkeypatch。"""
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
    """重复时刻跨多页时完整遍历不漏不重。Args: monkeypatch。"""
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
    """亚秒与微秒级时间戳翻页不截断不漏重。Args: monkeypatch。"""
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
    """旧格式纯时间戳游标兼容翻页不漏同秒行。Args: monkeypatch。"""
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
    """锚点行缺失时不误跳过更晚时刻的行。Args: monkeypatch。"""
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
    """非法 skip 或多余游标字段被拒绝。Args: monkeypatch, bad_cursor。"""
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
    """游标越过区间右端时返回空页且不查源。Args: monkeypatch。"""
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
