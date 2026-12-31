"""历史查询服务的游标分页、时间入参校验与聚合映射契约测试。"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from lib.web import CursorParams, decode_cursor, encode_cursor
from lib.web.pagination import MAX_PAGE_SIZE
from platform_server.apps.collect.errors import HistoryQueryInvalid
from platform_server.apps.collect.schemas import AggregateIn
from platform_server.apps.collect.services import history_service
from unit.collect_fakes import FakeHistorySource

SOURCE_ID = uuid.UUID("0192f0c0-0000-7000-8000-0000000000d1")  # 测试数据源 ID
NODE_KEY = f"{SOURCE_ID}:outlet_temp"  # 测试点位节点键
RANGE_START = datetime(2026, 8, 1, tzinfo=UTC)  # 查询起始时间
RANGE_END = datetime(2026, 8, 2, tzinfo=UTC)  # 查询结束时间


def build_row(minute: int, value: float | None) -> dict[str, object]:
    """一行归档记录。

    Args: minute, value。
    """
    return {
        "source_id": SOURCE_ID,
        "point_code": "outlet_temp",
        "ts": datetime(2026, 8, 1, 0, minute, tzinfo=UTC),
        "value_num": value,
        "value_text": None,
        "quality": "good",
    }


def bucket_row(index: int) -> dict[str, object]:
    """一行聚合结果。

    Args: index。
    """
    return {
        "source_id": SOURCE_ID,
        "point_code": "outlet_temp",
        "bucket_start": RANGE_START + timedelta(minutes=index),
        "bucket_value": float(index),
        "sample_count": 1,
    }


def build_aggregate() -> AggregateIn:
    """一次单点位、一分钟桶的聚合入参。"""
    return AggregateIn(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
        interval="1m",
    )


def build_query() -> history_service.HistoryQuery:
    """一条一天区间、单点位的查询。"""
    return history_service.build_query(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
    )


def test_an_empty_range_is_refused() -> None:
    """验证结束时间早于起始时间时拒绝查询。"""
    with pytest.raises(HistoryQueryInvalid) as raised:
        history_service.build_query(
            node_keys=[NODE_KEY],
            range_start=RANGE_END,
            range_end=RANGE_START,
        )
    assert raised.value.details[0].field == "range_end"
    assert raised.value.details[0].code == "empty_range"


def test_a_malformed_node_key_points_at_its_position() -> None:
    """验证非法节点键的错误详情指向对应数组下标。"""
    with pytest.raises(HistoryQueryInvalid) as raised:
        history_service.build_query(
            node_keys=[NODE_KEY, "没有冒号"],
            range_start=RANGE_START,
            range_end=RANGE_END,
        )
    assert raised.value.details[0].field == "node_keys[1]"
    assert raised.value.details[0].code == "invalid_node_key"


def test_a_naive_moment_is_refused() -> None:
    """验证缺少时区信息的时间字符串被拒绝。"""
    with pytest.raises(HistoryQueryInvalid) as raised:
        history_service.parse_moment("2026-08-01T00:00:00", "range_start")
    assert raised.value.details[0].code == "missing_timezone"


def test_an_unparsable_moment_is_refused() -> None:
    """验证无法解析的时间字符串被拒绝。"""
    with pytest.raises(HistoryQueryInvalid) as raised:
        history_service.parse_moment("昨天", "range_start")
    assert raised.value.details[0].code == "invalid_format"


def test_a_zulu_moment_parses_to_utc() -> None:
    """验证带 Z 后缀的时间字符串解析为 UTC 时间。"""
    moment = history_service.parse_moment("2026-08-01T00:00:00Z", "range_start")
    assert moment == RANGE_START


async def test_a_full_page_reports_more_and_hands_back_a_cursor() -> None:
    """验证满页结果标记还有更多数据并返回下一页游标。"""
    source = FakeHistorySource(
        rows=[build_row(index, 1.0) for index in range(3)]
    )
    page = await history_service.read_history(
        source, query=build_query(), page=CursorParams(limit=2, after=None)
    )
    assert len(page.items) == 2
    assert page.has_more is True
    assert page.next is not None
    anchor = decode_cursor(page.next)
    assert anchor["point_code"] == "outlet_temp"
    assert anchor["source_id"] == str(SOURCE_ID)
    assert anchor["ts"] == "2026-08-01T00:01:00+00:00"


async def test_a_short_page_has_no_cursor() -> None:
    """验证不足一页的结果标记无后续数据且不返回游标。"""
    source = FakeHistorySource(rows=[build_row(0, 1.0)])
    page = await history_service.read_history(
        source, query=build_query(), page=CursorParams(limit=5, after=None)
    )
    assert page.has_more is False
    assert page.next is None


async def test_the_page_asks_for_one_row_more_than_the_limit() -> None:
    """验证分页查询多取一行用于判断是否还有下一页。"""
    source = FakeHistorySource(rows=[])
    await history_service.read_history(
        source, query=build_query(), page=CursorParams(limit=10, after=None)
    )
    assert source.last_params["row_limit"] == 11


async def test_a_cursor_is_carried_into_the_next_query() -> None:
    """验证上一页返回的游标会传入后续查询条件。"""
    source = FakeHistorySource(
        rows=[build_row(index, 1.0) for index in range(3)]
    )
    first = await history_service.read_history(
        source, query=build_query(), page=CursorParams(limit=2, after=None)
    )
    assert first.next is not None
    await history_service.read_history(
        source,
        query=build_query(),
        page=CursorParams(limit=2, after=first.next),
    )
    assert source.last_params["after_point_code"] == "outlet_temp"


async def test_a_cursor_with_an_unreadable_moment_is_refused() -> None:
    """验证游标中的时间戳不可解析时返回 400 错误。"""
    forged = encode_cursor(
        {"ts": "昨天", "source_id": str(SOURCE_ID), "point_code": "outlet_temp"}
    )
    with pytest.raises(HistoryQueryInvalid) as raised:
        await history_service.read_history(
            FakeHistorySource(),
            query=build_query(),
            page=CursorParams(limit=2, after=forged),
        )
    assert raised.value.http_status == 400


@pytest.mark.parametrize(
    ("source_id", "point_code"),
    [("not-a-uuid", "outlet_temp"), ("", "outlet_temp"), (None, "x")],
    ids=["not-a-uuid", "empty", "missing"],
)
async def test_a_cursor_with_a_bad_anchor_is_refused_before_querying(
    source_id: str | None, point_code: str
) -> None:
    """验证非法游标锚点在查询前即被拒绝。

    Args: source_id, point_code。
    """
    anchor = {"ts": "2026-08-01T00:00:00Z", "point_code": point_code}
    if source_id is not None:
        anchor["source_id"] = source_id
    source = FakeHistorySource()
    with pytest.raises(HistoryQueryInvalid) as raised:
        await history_service.read_history(
            source,
            query=build_query(),
            page=CursorParams(limit=2, after=encode_cursor(anchor)),
        )
    assert raised.value.http_status == 400
    assert source.queries == []


async def test_a_cursor_without_a_point_code_is_refused() -> None:
    """验证缺少点位编码的游标会被拒绝。"""
    forged = encode_cursor(
        {"ts": "2026-08-01T00:00:00Z", "source_id": str(SOURCE_ID)}
    )
    with pytest.raises(HistoryQueryInvalid):
        await history_service.read_history(
            FakeHistorySource(),
            query=build_query(),
            page=CursorParams(limit=2, after=forged),
        )


async def test_a_text_value_round_trips_through_the_archive_columns() -> None:
    """验证归档文本列中的 JSON 值会反序列化返回。"""
    row = build_row(0, None)
    row["value_text"] = '{"mode": "auto"}'
    source = FakeHistorySource(rows=[row])
    page = await history_service.read_history(
        source, query=build_query(), page=CursorParams(limit=5, after=None)
    )
    assert page.items[0].value == {"mode": "auto"}


async def test_an_unknown_quality_reads_back_as_bad() -> None:
    """验证未知质量标识读取时归为 bad。"""
    row = build_row(0, 1.0)
    row["quality"] = "很好"
    source = FakeHistorySource(rows=[row])
    page = await history_service.read_history(
        source, query=build_query(), page=CursorParams(limit=5, after=None)
    )
    assert page.items[0].quality == "bad"


async def test_an_unsupported_aggregate_is_refused() -> None:
    """验证不支持的聚合函数名会被拒绝。"""
    payload = AggregateIn(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
        interval="15m",
        aggregate="median",
    )
    with pytest.raises(HistoryQueryInvalid) as raised:
        await history_service.aggregate_history(
            FakeHistorySource(), payload=payload, default_timezone="UTC"
        )
    assert raised.value.details[0].field == "aggregate"


async def test_the_response_echoes_the_default_timezone() -> None:
    """验证未指定时区时聚合结果回显默认时区。"""
    payload = AggregateIn(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
        interval="1h",
    )
    result = await history_service.aggregate_history(
        FakeHistorySource(), payload=payload, default_timezone="Asia/Shanghai"
    )
    assert result.timezone == "Asia/Shanghai"
    assert result.interval == "1h"
    assert result.aggregate == "avg"


async def test_an_explicit_timezone_wins_over_the_default() -> None:
    """验证请求显式指定的时区覆盖默认时区。"""
    payload = AggregateIn(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
        interval="1d",
        timezone="UTC",
    )
    source = FakeHistorySource()
    result = await history_service.aggregate_history(
        source, payload=payload, default_timezone="Asia/Shanghai"
    )
    assert result.timezone == "UTC"
    assert source.last_params["bucket_timezone"] == "UTC"


async def test_the_window_suffix_becomes_a_postgres_interval() -> None:
    """验证窗口简写正确转换为对应的时间间隔参数。"""
    source = FakeHistorySource()
    for interval, expected in (
        ("30s", timedelta(seconds=30)),
        ("15m", timedelta(minutes=15)),
        ("2h", timedelta(hours=2)),
        ("1d", timedelta(days=1)),
    ):
        payload = AggregateIn(
            node_keys=[NODE_KEY],
            range_start=RANGE_START,
            range_end=RANGE_END,
            interval=interval,
        )
        await history_service.aggregate_history(
            source, payload=payload, default_timezone="UTC"
        )
        assert source.last_params["bucket_width"] == expected


async def test_a_bucket_row_maps_into_the_public_shape() -> None:
    """验证聚合结果行正确映射为对外输出结构。"""
    source = FakeHistorySource(
        rows=[
            {
                "source_id": SOURCE_ID,
                "point_code": "outlet_temp",
                "bucket_start": datetime(2026, 8, 1, tzinfo=UTC),
                "bucket_value": 21.5,
                "sample_count": 60,
            }
        ]
    )
    payload = AggregateIn(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
        interval="1h",
    )
    result = await history_service.aggregate_history(
        source, payload=payload, default_timezone="UTC"
    )
    assert result.items[0].node_key == NODE_KEY
    assert result.items[0].value == 21.5
    assert result.items[0].sample_count == 60


async def test_a_full_bucket_result_says_it_was_truncated() -> None:
    """验证聚合结果超出上限时截断并标记已截断。"""
    source = FakeHistorySource(
        rows=[bucket_row(index) for index in range(MAX_PAGE_SIZE + 1)]
    )
    result = await history_service.aggregate_history(
        source, payload=build_aggregate(), default_timezone="UTC"
    )
    assert result.is_truncated is True
    assert len(result.items) == MAX_PAGE_SIZE


async def test_a_result_under_the_cap_is_not_called_truncated() -> None:
    """验证未达上限的聚合结果标记为未截断。"""
    source = FakeHistorySource(rows=[bucket_row(0)])
    result = await history_service.aggregate_history(
        source, payload=build_aggregate(), default_timezone="UTC"
    )
    assert result.is_truncated is False


async def test_a_bucket_with_no_samples_reads_back_as_null() -> None:
    """验证无样本时间桶的聚合值返回 None。"""
    source = FakeHistorySource(
        rows=[
            {
                "source_id": str(SOURCE_ID),
                "point_code": "outlet_temp",
                "bucket_start": "2026-08-01T00:00:00+00:00",
                "bucket_value": None,
                "sample_count": 0,
            }
        ]
    )
    payload = AggregateIn(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
        interval="1h",
    )
    result = await history_service.aggregate_history(
        source, payload=payload, default_timezone="UTC"
    )
    assert result.items[0].value is None


async def test_read_history_parses_node_keys_once_and_skips_cursor_resplit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证历史分页仅在构建查询时拆解节点键且构造游标不再重拆。

    Args: monkeypatch。
    """
    calls: list[str] = []
    real_split = history_service.split_node_key

    def spy_split(raw: str) -> tuple[uuid.UUID, str]:
        """记录节点键拆解调用并转交真实实现。Args: raw。"""
        calls.append(raw)
        return real_split(raw)

    monkeypatch.setattr(history_service, "split_node_key", spy_split)
    query = build_query()
    assert len(calls) == 1
    source = FakeHistorySource(
        rows=[build_row(index, float(index)) for index in range(3)]
    )
    page = await history_service.read_history(
        source, query=query, page=CursorParams(limit=2, after=None)
    )
    assert len(calls) == 1
    assert page.has_more is True
    assert page.next is not None
    assert decode_cursor(page.next) == {
        "ts": "2026-08-01T00:01:00+00:00",
        "source_id": str(SOURCE_ID),
        "point_code": "outlet_temp",
    }


async def test_aggregate_rejects_empty_interval_and_unknown_timezone() -> None:
    """验证聚合查询拒绝非正窗口宽度与未知时区并保留字段错误口径。"""
    zero_interval = AggregateIn(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
        interval="0m",
    )
    with pytest.raises(HistoryQueryInvalid) as interval_error:
        await history_service.aggregate_history(
            FakeHistorySource(), payload=zero_interval, default_timezone="UTC"
        )
    assert interval_error.value.details[0].field == "interval"
    assert interval_error.value.details[0].code == "empty_interval"

    bad_timezone = AggregateIn(
        node_keys=[NODE_KEY],
        range_start=RANGE_START,
        range_end=RANGE_END,
        interval="5m",
        timezone="Mars/Olympus",
    )
    with pytest.raises(HistoryQueryInvalid) as tz_error:
        await history_service.aggregate_history(
            FakeHistorySource(), payload=bad_timezone, default_timezone="UTC"
        )
    assert tz_error.value.details[0].field == "timezone"
    assert tz_error.value.details[0].code == "unknown_timezone"


async def test_latest_queries_parse_each_node_key_once_and_keep_error_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单点与批量最新查询仅拆解一次节点键并保持错误字段路径。

    Args: monkeypatch。
    """
    calls: list[str] = []
    real_split = history_service.split_node_key

    def spy_split(raw: str) -> tuple[uuid.UUID, str]:
        """记录节点键拆解调用并转交真实实现。Args: raw。"""
        calls.append(raw)
        return real_split(raw)

    monkeypatch.setattr(history_service, "split_node_key", spy_split)
    source = FakeHistorySource(rows=[build_row(0, 12.5)])
    latest = await history_service.latest_record(source, NODE_KEY)
    assert latest is not None
    assert latest.value == 12.5
    assert calls == [NODE_KEY]

    calls.clear()
    many = await history_service.latest_records(source, [NODE_KEY, NODE_KEY])
    assert list(many) == [NODE_KEY]
    assert calls == [NODE_KEY]

    with pytest.raises(HistoryQueryInvalid) as single_error:
        await history_service.latest_record(source, "bad-key")
    assert single_error.value.details[0].field == "node_key"
    assert single_error.value.details[0].code == "invalid_node_key"


async def test_structured_latest_records_parses_each_unique_key_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证结构化读侧批量最新查询单次解析节点键并保留越界下标错误。

    Args: monkeypatch。
    """
    calls: list[str] = []
    real_split = history_service.split_node_key

    def spy_split(raw: str) -> tuple[uuid.UUID, str]:
        """记录节点键拆解调用并转交真实实现。Args: raw。"""
        calls.append(raw)
        return real_split(raw)

    class _StructuredStub:
        """最小结构化历史读侧替身。"""

        async def fetch_all(
            self, _sql: str, _params: dict[str, object]
        ) -> list[dict[str, object]]:
            """满足协议签名的空原始查询实现。Args: _sql, _params。"""
            return []

        async def read_range(
            self, _window: object, _cursor: object
        ) -> list[dict[str, object]]:
            """返回空区间读数。Args: _window, _cursor。"""
            return []

        async def aggregate_buckets(
            self,
            _window: object,
            *,
            aggregate: str,
            interval: timedelta,
            timezone: str,
        ) -> list[dict[str, object]]:
            """返回空聚合结果。Args: _window, aggregate, interval, timezone。"""
            del aggregate, interval, timezone
            return []

        async def read_latest(self, _ref: object) -> dict[str, object] | None:
            """返回单点样本。Args: _ref。"""
            return build_row(0, 7.5)

        async def read_latest_many(
            self, _refs: object
        ) -> dict[tuple[uuid.UUID, str], dict[str, object]]:
            """返回批量最新样本映射。Args: _refs。"""
            return {(SOURCE_ID, "outlet_temp"): build_row(0, 7.5)}

        async def aggregate_grid_cells(
            self, **_kwargs: object
        ) -> list[dict[str, object]]:
            """返回空网格聚合结果。Args: _kwargs。"""
            return []

        async def read_previous_bucket_ends(
            self, **_kwargs: object
        ) -> list[dict[str, object]]:
            """返回空前驱桶末值。Args: _kwargs。"""
            return []

        async def read_report_archive(
            self, **_kwargs: object
        ) -> list[dict[str, object]]:
            """返回空报告归档结果。Args: _kwargs。"""
            return []

    monkeypatch.setattr(history_service, "split_node_key", spy_split)
    stub = _StructuredStub()
    result = await history_service.latest_records(stub, [NODE_KEY, NODE_KEY])
    assert result[NODE_KEY].value == 7.5
    assert calls == [NODE_KEY]

    with pytest.raises(HistoryQueryInvalid) as batch_error:
        await history_service.latest_records(stub, [NODE_KEY, "bad-key"])
    assert batch_error.value.details[0].field == "node_keys[1]"
    assert batch_error.value.details[0].code == "invalid_node_key"
