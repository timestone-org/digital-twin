"""验证 TDengine 点位历史写入器的校验、两级去重与 STMT2 批写切片契约。"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta, timezone
from typing import Any
from uuid import UUID

import pytest

from collector_server.apps.collect.services import TdenginePointHistoryStore
from collector_server.apps.collect.services.tdengine_history_store import (
    _L1_TABLE_CHUNK_SIZE,
    _L2_TABLE_CHUNK_SIZE,
    _L2_TS_IN_CHUNK_SIZE,
    _MAX_QUERY_CONCURRENCY,
    _gather_bounded,
)
from lib.db import (
    TDENGINE_CAPABILITIES,
    TdengineError,
    TdengineErrorKind,
    TdengineStmt2Batch,
    datetime_to_us,
)
from timeseries import (
    TDENGINE_POINT_HISTORY_STABLE,
    TDENGINE_VALUE_TEXT_MAX_BYTES,
    point_subtable_name,
)

SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 测试数据源 ID
BASE_TS = datetime(2026, 6, 15, 8, 0, 0, tzinfo=UTC)  # 测试基准时刻
_QUOTED_STR_RE = re.compile(r"'([^']*)'")  # SQL 单引号字面量提取模式
_RANGE_RE = re.compile(r"ts >= (-?\d+) AND ts <= (-?\d+)")  # 区间边界提取模式
# 单子表精确 IN 查询提取模式
_CHILD_TABLE_RE = re.compile(r"FROM `([^`]+)` WHERE ts IN \(([^)]+)\)")


def _make_row(
    source_id: UUID = SOURCE_ID,
    *,
    point_code: str = "outlet_temp",
    ts: object = BASE_TS,
    value_num: object = 21.5,
    value_text: object = None,
    quality: object = "good",
) -> dict[str, Any]:
    """构造测试用点位历史行字典。

    Args: source_id, point_code, ts, value_num, value_text, quality。
    """
    return {
        "source_id": source_id,
        "point_code": point_code,
        "ts": ts,
        "value_num": value_num,
        "value_text": value_text,
        "quality": quality,
    }


def _format_tdengine_utc(ts_us: int) -> str:
    """将微秒时间戳格式化为 TDengine 返回的 UTC 字符串格式。Args: ts_us。"""
    moment = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(microseconds=ts_us)
    if moment.microsecond:
        return f"{moment:%Y-%m-%d %H:%M:%S.%f} UTC"
    return f"{moment:%Y-%m-%d %H:%M:%S} UTC"


class _FakeTdengineClient:
    """模拟 TDengine LWW 存储语义与 L1/L2 SQL 查询的进程内客户端假件。"""

    def __init__(
        self,
        *,
        use_int_ts: bool = False,
        should_yield_on_query: bool = False,
        query_hook: (
            Callable[[str], list[dict[str, object]] | None] | None
        ) = None,
    ) -> None:
        """初始化内存表、调用记录与并发观测状态。

        Args: use_int_ts, should_yield_on_query, query_hook。
        """
        self.tables: dict[
            str, dict[int, tuple[float | None, str | None, str]]
        ] = {}
        self.tags: dict[str, tuple[object, ...]] = {}
        self.queries: list[str] = []
        self.inserts: list[tuple[str, list[TdengineStmt2Batch]]] = []
        self.in_flight = 0
        self.max_in_flight = 0
        self.insert_error: Exception | None = None
        self.use_int_ts = use_int_ts
        self.should_yield_on_query = should_yield_on_query
        self.query_hook = query_hook

    def seed(
        self,
        table_name: str,
        ts_us: int,
        *,
        value_num: float | None = 1.0,
        value_text: str | None = None,
        quality: str = "good",
    ) -> None:
        """向指定内存子表预置一条既有记录。

        Args: table_name, ts_us, value_num, value_text, quality。
        """
        self.tables.setdefault(table_name, {})[ts_us] = (
            value_num,
            value_text,
            quality,
        )

    def _encode_ts(self, ts_us: int) -> object:
        """按模式输出微秒整数或 UTC 文本时间戳。Args: ts_us。"""
        if self.use_int_ts:
            return ts_us
        return _format_tdengine_utc(ts_us)

    async def query(
        self, sql: str, *, timeout_s: float | None = None
    ) -> list[dict[str, object]]:
        """解析并执行 L1 与 L2 测试查询语句，记录并发峰值。

        Args: sql, timeout_s。
        """
        del timeout_s
        self.queries.append(sql)
        self.in_flight += 1
        self.max_in_flight = max(self.max_in_flight, self.in_flight)
        try:
            if self.should_yield_on_query:
                await asyncio.sleep(0)
            if self.query_hook is not None:
                custom = self.query_hook(sql)
                if custom is not None:
                    return custom
            return self._execute_sql(sql)
        finally:
            self.in_flight -= 1

    def _execute_sql(self, sql: str) -> list[dict[str, object]]:
        """根据语句形态分派 L1 末值、L2 区间或单表精确查询。Args: sql。"""
        if "LAST(ts) AS last_ts" in sql:
            requested = _QUOTED_STR_RE.findall(sql)
            return [
                {
                    "tbname": name,
                    "last_ts": self._encode_ts(max(self.tables[name])),
                }
                for name in requested
                if self.tables.get(name)
            ]
        range_match = _RANGE_RE.search(sql)
        if range_match is not None:
            min_us = int(range_match.group(1))
            max_us = int(range_match.group(2))
            requested = _QUOTED_STR_RE.findall(sql)
            found: list[dict[str, object]] = []
            for name in requested:
                found.extend(
                    {"tbname": name, "ts": self._encode_ts(ts_us)}
                    for ts_us in sorted(self.tables.get(name, {}))
                    if min_us <= ts_us <= max_us
                )
            return found
        child_match = _CHILD_TABLE_RE.search(sql)
        if child_match is not None:
            table_name = child_match.group(1)
            if table_name not in self.tables:
                raise TdengineError(
                    "表不存在",
                    kind=TdengineErrorKind.TABLE_NOT_FOUND,
                    vendor_code=0x2603,
                )
            wanted = {
                int(part.strip()) for part in child_match.group(2).split(",")
            }
            return [
                {"ts": self._encode_ts(ts_us)}
                for ts_us in sorted(self.tables[table_name])
                if ts_us in wanted
            ]
        raise AssertionError(f"未识别的测试查询：{sql}")

    async def stmt2_insert(
        self,
        sql: str,
        batches: Sequence[TdengineStmt2Batch],
        *,
        timeout_s: float | None = None,
    ) -> int:
        """按 TDengine 同主键覆盖语义写入内存子表并返回影响行数。

        Args: sql, batches, timeout_s。
        """
        del timeout_s
        if self.insert_error is not None:
            raise self.insert_error
        snapshot = list(batches)
        self.inserts.append((sql, snapshot))
        affected = 0
        for batch in snapshot:
            assert batch.table_name is not None
            self.tags[batch.table_name] = tuple(tag.value for tag in batch.tags)
            target = self.tables.setdefault(batch.table_name, {})
            for raw_ts, raw_num, raw_text, raw_qual in zip(
                *(column.values for column in batch.columns), strict=True
            ):
                assert isinstance(raw_ts, int)
                assert raw_num is None or isinstance(raw_num, float)
                assert raw_text is None or isinstance(raw_text, str)
                assert isinstance(raw_qual, str)
                target[raw_ts] = (raw_num, raw_text, raw_qual)
                affected += 1
        return affected


async def test_empty_batch_returns_zero_without_touching_client() -> None:
    """验证空批次直接返回零且不触发任何查询或写入调用。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    assert await store.store([]) == 0
    assert client.queries == []
    assert client.inserts == []


def test_batch_rows_clamped_between_one_and_engine_capability_cap() -> None:
    """验证批大小被收敛在 1 至引擎单批能力上限之间且校验超级表名。"""
    client = _FakeTdengineClient()
    for raw, expected in (
        (0, 1),
        (-5, 1),
        (1_000_000, TDENGINE_CAPABILITIES.max_batch_rows),
        (256, 256),
    ):
        store = TdenginePointHistoryStore(client=client, batch_rows=raw)
        assert store.batch_rows == expected
    with pytest.raises(ValueError, match="非法的 TDengine 标识符"):
        TdenginePointHistoryStore(
            client=client, batch_rows=10, stable_name="bad;table"
        )


@pytest.mark.parametrize(
    ("overrides", "match_text"),
    [
        pytest.param({"source_id": "not-a-uuid"}, "source_id", id="bad-src"),
        pytest.param({"point_code": ""}, "point_code", id="empty-code"),
        pytest.param({"point_code": 123}, "point_code", id="non-str-code"),
        pytest.param({"point_code": "bad\x00code"}, "point_code", id="nul-pt"),
        pytest.param({"point_code": "p" * 513}, "point_code", id="long-code"),
        pytest.param({"ts": "2026-06-15T08:00:00Z"}, "ts", id="non-dt-ts"),
        pytest.param({"quality": "excellent"}, "质量位", id="unknown-quality"),
        pytest.param({"quality": None}, "质量位", id="null-quality"),
        pytest.param({"value_num": True}, "value_num", id="bool-num"),
        pytest.param({"value_num": "21.5"}, "value_num", id="str-num"),
        pytest.param({"value_num": float("nan")}, "value_num", id="nan-num"),
        pytest.param({"value_num": float("inf")}, "value_num", id="inf-num"),
        pytest.param({"value_text": 123}, "value_text", id="non-str-text"),
        pytest.param({"value_text": "bad\x00text"}, "value_text", id="nul-txt"),
        pytest.param(
            {"value_text": "a" * (TDENGINE_VALUE_TEXT_MAX_BYTES + 1)},
            "字节上限",
            id="ascii-text-over-limit",
        ),
        pytest.param(
            {"value_text": "中" * (TDENGINE_VALUE_TEXT_MAX_BYTES // 3 + 1)},
            "字节上限",
            id="utf8-text-over-limit",
        ),
    ],
)
async def test_invalid_row_fields_are_rejected_before_any_io(
    overrides: dict[str, Any], match_text: str
) -> None:
    """验证任意字段非法或超限都会在访问存储前抛出 ValueError。

    Args: overrides, match_text。
    """
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    with pytest.raises(ValueError, match=match_text):
        await store.store([_make_row(**overrides)])
    assert client.queries == []
    assert client.inserts == []


async def test_invalid_duplicate_row_still_fails_validation() -> None:
    """验证与首行同时间戳的后续非法行仍会被校验拒绝。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    with pytest.raises(ValueError, match="质量位"):
        await store.store(
            [
                _make_row(value_num=10.0, quality="good"),
                _make_row(value_num=20.0, quality="invalid"),
            ]
        )
    assert client.inserts == []


async def test_intra_batch_keep_first_and_case_sensitive_subtable_routing() -> (
    None
):
    """验证批内 Keep-First 去重、大小写敏感子表路由及多类型合法值落库。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    plus_eight = timezone(timedelta(hours=8))
    naive_ts = datetime(2026, 6, 15, 8, 0, 5)  # noqa: DTZ001
    aware_ts = datetime(2026, 6, 15, 16, 0, 0, tzinfo=plus_eight)
    max_text = "a" * TDENGINE_VALUE_TEXT_MAX_BYTES

    inserted = await store.store(
        [
            _make_row(point_code="Temp1", ts=aware_ts, value_num=10),
            _make_row(
                point_code="Temp1", ts=BASE_TS, value_num=99.0, quality="bad"
            ),
            _make_row(
                point_code="temp1",
                ts=naive_ts,
                value_num=None,
                value_text=max_text,
                quality="uncertain",
            ),
            _make_row(
                point_code="temp1",
                ts=BASE_TS,
                value_num=None,
                value_text="",
                quality="bad",
            ),
        ]
    )

    assert inserted == 3
    upper_tb = point_subtable_name(SOURCE_ID, "Temp1")
    lower_tb = point_subtable_name(SOURCE_ID, "temp1")
    assert upper_tb != lower_tb
    assert client.tables[upper_tb] == {
        datetime_to_us(BASE_TS): (10.0, None, "good")
    }
    assert client.tables[lower_tb] == {
        datetime_to_us(BASE_TS): (None, "", "bad"),
        datetime_to_us(naive_ts): (None, max_text, "uncertain"),
    }
    assert client.tags[upper_tb] == (str(SOURCE_ID), "Temp1")
    assert client.tags[lower_tb] == (str(SOURCE_ID), "temp1")
    assert len(client.queries) == 1
    assert f"USING `{TDENGINE_POINT_HISTORY_STABLE}`" in client.inserts[0][0]


async def test_l1_fast_path_skips_l2_for_new_and_monotonic_subtables() -> None:
    """验证新子表与时间戳严格递增的子表通过 L1 快路径直接跳过 L2 查询。"""
    client = _FakeTdengineClient(use_int_ts=True)
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    tb_existing = point_subtable_name(SOURCE_ID, "existing")
    client.seed(tb_existing, datetime_to_us(BASE_TS), value_num=1.0)

    next_ts = BASE_TS + timedelta(microseconds=1)
    inserted = await store.store(
        [
            _make_row(point_code="existing", ts=next_ts, value_num=2.0),
            _make_row(point_code="brand_new", ts=BASE_TS, value_num=3.0),
        ]
    )

    assert inserted == 2
    assert len(client.queries) == 1
    assert "LAST(ts) AS last_ts" in client.queries[0]
    assert client.tables[tb_existing][datetime_to_us(next_ts)] == (
        2.0,
        None,
        "good",
    )


async def test_l1_chunks_subtables_by_500_with_bounded_concurrency() -> None:
    """验证 L1 按 500 张子表分片并受最大并发上限约束。"""
    client = _FakeTdengineClient(should_yield_on_query=True)
    store = TdenginePointHistoryStore(client=client, batch_rows=5000)
    total_tables = _L1_TABLE_CHUNK_SIZE * 5 + 10
    rows = [
        _make_row(point_code=f"pt_{index}", ts=BASE_TS)
        for index in range(total_tables)
    ]

    inserted = await store.store(rows)

    assert inserted == total_tables
    assert len(client.queries) == 6
    assert 1 <= client.max_in_flight <= _MAX_QUERY_CONCURRENCY


async def test_l2_narrow_prunes_duplicates_and_keeps_first_values() -> None:
    """验证窄时间窗碰撞通过超级表区间查询剔除重复行并保留既有首值。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    t1 = BASE_TS
    t2 = BASE_TS + timedelta(seconds=10)
    t3 = BASE_TS + timedelta(seconds=20)
    tb = point_subtable_name(SOURCE_ID, "pressure")
    client.seed(tb, datetime_to_us(t1), value_num=100.0)
    client.seed(tb, datetime_to_us(t2), value_num=200.0)

    replay_count = await store.store(
        [
            _make_row(point_code="pressure", ts=t1, value_num=999.0),
            _make_row(point_code="pressure", ts=t2, value_num=888.0),
        ]
    )
    assert replay_count == 0
    assert client.inserts == []
    assert client.tables[tb][datetime_to_us(t1)][0] == 100.0

    mixed_count = await store.store(
        [
            _make_row(point_code="pressure", ts=t2, value_num=777.0),
            _make_row(point_code="pressure", ts=t3, value_num=300.0),
        ]
    )
    assert mixed_count == 1
    assert client.tables[tb][datetime_to_us(t2)][0] == 200.0
    assert client.tables[tb][datetime_to_us(t3)][0] == 300.0


async def test_l2_narrow_chunks_by_200_and_splits_distant_clusters() -> None:
    """验证窄窗碰撞按 200 子表分片且自动分离相距超过 6 小时的时间簇。"""
    client = _FakeTdengineClient(should_yield_on_query=True)
    store = TdenginePointHistoryStore(client=client, batch_rows=5000)
    t_old = datetime(1970, 1, 1, 0, 1, 0, tzinfo=UTC)
    t_new = BASE_TS
    rows: list[dict[str, Any]] = []
    for index in range(_L2_TABLE_CHUNK_SIZE + 5):
        code = f"new_{index}"
        client.seed(point_subtable_name(SOURCE_ID, code), datetime_to_us(t_new))
        rows.append(_make_row(point_code=code, ts=t_new, value_num=2.0))
    for index in range(3):
        code = f"old_{index}"
        client.seed(point_subtable_name(SOURCE_ID, code), datetime_to_us(t_old))
        rows.append(_make_row(point_code=code, ts=t_old, value_num=2.0))

    inserted = await store.store(rows)

    assert inserted == 0
    l2_queries = [
        sql
        for sql in client.queries
        if "AND ts >=" in sql and "AND ts <=" in sql
    ]
    assert len(l2_queries) == 3
    assert client.max_in_flight <= _MAX_QUERY_CONCURRENCY


async def test_straddling_batch_uses_tight_candidate_upper_bound_in_l2() -> (
    None
):
    """验证跨越历史末值的宽间隔批次只按碰撞子集计算精确区间上界。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    t_1970 = datetime(1970, 1, 1, 0, 0, 0, tzinfo=UTC)
    t_2025 = datetime(2025, 1, 1, 0, 0, 0, tzinfo=UTC)
    t_2026 = BASE_TS
    tb = point_subtable_name(SOURCE_ID, "straddle")
    client.seed(tb, datetime_to_us(t_1970), value_num=1.0)
    client.seed(tb, datetime_to_us(t_2025), value_num=2.0)

    inserted = await store.store(
        [
            _make_row(point_code="straddle", ts=t_1970, value_num=9.0),
            _make_row(point_code="straddle", ts=t_2026, value_num=3.0),
        ]
    )

    assert inserted == 1
    l2_sql = client.queries[1]
    assert "ts >= 0 AND ts <= 0" in l2_sql
    assert client.tables[tb][datetime_to_us(t_1970)][0] == 1.0
    assert client.tables[tb][datetime_to_us(t_2026)][0] == 3.0


async def test_l2_wide_span_falls_back_to_single_table_in_chunks() -> None:
    """验证单子表碰撞跨度超 6 小时时退回单子表分片 IN 查询并过滤既有行。"""
    client = _FakeTdengineClient(should_yield_on_query=True)
    store = TdenginePointHistoryStore(client=client, batch_rows=1000)
    tb = point_subtable_name(SOURCE_ID, "wide_point")
    t_1970 = datetime(1970, 1, 1, 0, 0, 0, tzinfo=UTC)
    client.seed(tb, datetime_to_us(t_1970), value_num=1.0)
    client.seed(tb, datetime_to_us(BASE_TS), value_num=2.0)

    rows = [_make_row(point_code="wide_point", ts=t_1970, value_num=99.0)]
    rows.extend(
        _make_row(
            point_code="wide_point",
            ts=BASE_TS - timedelta(seconds=step),
            value_num=float(step),
        )
        for step in range(_L2_TS_IN_CHUNK_SIZE + 5)
    )

    inserted = await store.store(rows)

    assert inserted == _L2_TS_IN_CHUNK_SIZE + 4
    wide_queries = [
        sql for sql in client.queries if f"FROM `{tb}` WHERE ts IN (" in sql
    ]
    assert len(wide_queries) == 2
    assert client.tables[tb][datetime_to_us(t_1970)][0] == 1.0
    assert client.tables[tb][datetime_to_us(BASE_TS)][0] == 2.0


async def test_l2_wide_ignores_missing_table_and_propagates_errors() -> None:
    """验证单子表精确查询对表不存在静默放行，而连接异常原样向上传播。"""
    tb = point_subtable_name(SOURCE_ID, "ephemeral")
    t_1970 = datetime(1970, 1, 1, 0, 0, 0, tzinfo=UTC)

    def drop_after_l1(sql: str) -> list[dict[str, object]] | None:
        """在 L1 返回既有末值后模拟子表被删除。Args: sql。"""
        if "LAST(ts)" in sql:
            return [{"tbname": tb, "last_ts": datetime_to_us(BASE_TS)}]
        return None

    client = _FakeTdengineClient(query_hook=drop_after_l1)
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    inserted = await store.store(
        [
            _make_row(point_code="ephemeral", ts=t_1970, value_num=1.0),
            _make_row(point_code="ephemeral", ts=BASE_TS, value_num=2.0),
        ]
    )
    assert inserted == 2

    def fail_on_child(sql: str) -> list[dict[str, object]] | None:
        """在单子表精确查询时注入连接断开错误。Args: sql。"""
        if "LAST(ts)" in sql:
            return [{"tbname": tb, "last_ts": datetime_to_us(BASE_TS)}]
        raise TdengineError(
            "连接断开", kind=TdengineErrorKind.CONNECTION, is_retryable=True
        )

    failing_client = _FakeTdengineClient(query_hook=fail_on_child)
    failing_store = TdenginePointHistoryStore(
        client=failing_client, batch_rows=100
    )
    with pytest.raises(TdengineError):
        await failing_store.store(
            [
                _make_row(point_code="ephemeral", ts=t_1970),
                _make_row(point_code="ephemeral", ts=BASE_TS),
            ]
        )


async def test_l2_and_l1_ignore_unrelated_or_malformed_result_rows() -> None:
    """验证 L1 与 L2 查询结果含空值或无关子表行时被安全忽略。"""
    tb = point_subtable_name(SOURCE_ID, "target")

    def hook(sql: str) -> list[dict[str, object]] | None:
        """返回夹带空列与无关表名的查询结果。Args: sql。"""
        if "LAST(ts)" in sql:
            return [
                {"tbname": None, "last_ts": datetime_to_us(BASE_TS)},
                {"tbname": tb, "last_ts": None},
                {"tbname": tb, "last_ts": datetime_to_us(BASE_TS)},
            ]
        return [
            {"tbname": "cph_unrelated", "ts": datetime_to_us(BASE_TS)},
            {"tbname": tb, "ts": None},
            {"tbname": tb, "ts": datetime_to_us(BASE_TS)},
        ]

    client = _FakeTdengineClient(query_hook=hook)
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    assert await store.store([_make_row(point_code="target", ts=BASE_TS)]) == 0


async def test_l2_wide_ignores_null_timestamp_rows() -> None:
    """验证单子表精确查询返回空时间戳行时被安全跳过。"""
    tb = point_subtable_name(SOURCE_ID, "wide_null")
    t_1970 = datetime(1970, 1, 1, 0, 0, 0, tzinfo=UTC)

    def hook(sql: str) -> list[dict[str, object]] | None:
        """在宽窗单表查询中夹带空时间戳行。Args: sql。"""
        if "LAST(ts)" in sql:
            return [{"tbname": tb, "last_ts": datetime_to_us(BASE_TS)}]
        return [{"ts": None}, {"ts": datetime_to_us(t_1970)}]

    client = _FakeTdengineClient(query_hook=hook)
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    inserted = await store.store(
        [
            _make_row(point_code="wide_null", ts=t_1970, value_num=1.0),
            _make_row(point_code="wide_null", ts=BASE_TS, value_num=2.0),
        ]
    )
    assert inserted == 1


async def test_stmt2_sorts_ascending_and_packs_chunks() -> None:
    """验证 STMT2 按子表时间戳升序排列并严格按总行数上限切片提交。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=5)
    rows = [
        _make_row(
            point_code=code,
            ts=BASE_TS + timedelta(seconds=step),
            value_num=float(step),
        )
        for code, steps in (
            ("p_a", (3, 1, 2)),
            ("p_b", (4, 1, 3, 2)),
            ("p_c", (2, 1)),
        )
        for step in steps
    ]

    inserted = await store.store(rows)

    assert inserted == 9
    assert len(client.inserts) == 2
    chunk_one, chunk_two = client.inserts[0][1], client.inserts[1][1]
    assert sum(len(batch.columns[0].values) for batch in chunk_one) == 5
    assert sum(len(batch.columns[0].values) for batch in chunk_two) == 4
    first_ts = list(chunk_one[0].columns[0].values)
    assert first_ts == sorted(first_ts)


async def test_gather_bounded_handles_empty_and_propagates_errors() -> None:
    """验证有界并发辅助函数对空输入返回空并在多任务失败时传播异常。"""

    async def fail_on_two(item: int) -> int:
        """在输入为 2 时抛出受控异常。Args: item。"""
        await asyncio.sleep(0)
        if item == 2:
            raise RuntimeError("boom")
        return item

    assert await _gather_bounded([], fail_on_two, limit=2) == []
    with pytest.raises(RuntimeError, match="boom"):
        await _gather_bounded([1, 2, 3], fail_on_two, limit=2)


async def test_monotonic_writes_skip_l1_and_l2_after_first_batch() -> None:
    """验证同子表连续单调写入自第二批起跳过全部 L1 与 L2 查询。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    assert await store.store([_make_row(ts=BASE_TS, value_num=1.0)]) == 1
    assert len(client.queries) == 1
    client.queries.clear()
    for step in (1, 2):
        ts = BASE_TS + timedelta(seconds=step)
        assert await store.store([_make_row(ts=ts, value_num=float(step))]) == 1
    assert client.queries == []


async def test_warm_replay_and_backfill_skip_l1_and_keep_first() -> None:
    """验证命中水位缓存的重放与乱序回补跳过 L1 直走 L2 并保留首值。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=100)
    t1 = BASE_TS
    t2 = BASE_TS + timedelta(seconds=5)
    t3 = BASE_TS + timedelta(seconds=10)
    first_batch = [
        _make_row(ts=t1, value_num=10.0),
        _make_row(ts=t3, value_num=30.0),
    ]
    assert await store.store(first_batch) == 2
    client.queries.clear()
    replay = [
        _make_row(ts=t1, value_num=99.0),
        _make_row(ts=t3, value_num=88.0),
    ]
    assert await store.store(replay) == 0
    assert all("LAST(ts)" not in sql for sql in client.queries)
    assert await store.store([_make_row(ts=t2, value_num=20.0)]) == 1
    tb = point_subtable_name(SOURCE_ID, "outlet_temp")
    assert [
        client.tables[tb][datetime_to_us(moment)][0] for moment in (t1, t2, t3)
    ] == [10.0, 20.0, 30.0]


async def test_failed_stmt2_insert_does_not_pollute_watermark(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 STMT2 单片或中途失败不污染水位缓存，重试可幂等补全。

    Args: monkeypatch。
    """
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(client=client, batch_rows=2)
    client.insert_error = TdengineError(
        "断开", kind=TdengineErrorKind.CONNECTION
    )
    with pytest.raises(TdengineError):
        await store.store([_make_row(point_code="fresh_fail", ts=BASE_TS)])
    client.insert_error = None
    client.queries.clear()
    assert (
        await store.store([_make_row(point_code="fresh_fail", ts=BASE_TS)]) == 1
    )
    assert len(client.queries) == 1

    rows = [
        _make_row(ts=BASE_TS + timedelta(seconds=step), value_num=float(step))
        for step in range(4)
    ]
    real_insert = client.stmt2_insert
    calls = 0

    async def fail_on_second(
        sql: str,
        batches: Sequence[TdengineStmt2Batch],
        *,
        timeout_s: float | None = None,
    ) -> int:
        """首次调用放行、第二次模拟连接失败。Args: sql, batches, timeout_s。"""
        nonlocal calls
        calls += 1
        if calls == 2:
            raise TdengineError("中断", kind=TdengineErrorKind.CONNECTION)
        return await real_insert(sql, batches, timeout_s=timeout_s)

    monkeypatch.setattr(client, "stmt2_insert", fail_on_second)
    with pytest.raises(TdengineError):
        await store.store(rows)
    monkeypatch.setattr(client, "stmt2_insert", real_insert)
    assert await store.store(rows) == 2
    assert (
        len(client.tables[point_subtable_name(SOURCE_ID, "outlet_temp")]) == 4
    )


async def test_watermark_cache_eviction_and_zero_disable() -> None:
    """验证水位缓存达到上限后淘汰最旧条目回退 L1，容量为零时完全禁用缓存。"""
    client = _FakeTdengineClient()
    store = TdenginePointHistoryStore(
        client=client, batch_rows=100, max_watermark_cache=2
    )
    for code in ("p1", "p2", "p3"):
        assert await store.store([_make_row(point_code=code, ts=BASE_TS)]) == 1
    client.queries.clear()
    next_ts = BASE_TS + timedelta(seconds=1)
    warm_batch = [
        _make_row(point_code="p2", ts=next_ts),
        _make_row(point_code="p3", ts=next_ts),
    ]
    assert await store.store(warm_batch) == 2
    assert client.queries == []
    assert await store.store([_make_row(point_code="p1", ts=next_ts)]) == 1
    assert len(client.queries) == 1

    uncached = TdenginePointHistoryStore(
        client=client, batch_rows=100, max_watermark_cache=0
    )
    client.queries.clear()
    assert await uncached.store([_make_row(point_code="p9", ts=BASE_TS)]) == 1
    assert await uncached.store([_make_row(point_code="p9", ts=next_ts)]) == 1
    assert len(client.queries) == 2


async def test_new_store_instance_cold_starts_with_l1_keep_first() -> None:
    """验证重启或接管后新建实例冷启动自动查 L1 保持跨实例 Keep-First。"""
    client = _FakeTdengineClient()
    first = TdenginePointHistoryStore(client=client, batch_rows=100)
    assert await first.store([_make_row(ts=BASE_TS, value_num=10.0)]) == 1

    restarted = TdenginePointHistoryStore(client=client, batch_rows=100)
    client.queries.clear()
    assert await restarted.store([_make_row(ts=BASE_TS, value_num=99.0)]) == 0
    assert any("LAST(ts) AS last_ts" in sql for sql in client.queries)
    tb = point_subtable_name(SOURCE_ID, "outlet_temp")
    assert client.tables[tb][datetime_to_us(BASE_TS)][0] == 10.0
