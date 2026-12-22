"""在真实 TDengine 上验证点位历史写入、Keep-First 幂等、时间边界与毒行隔离。"""

from __future__ import annotations

import os
import re
import socket
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest

from collector_server.apps.collect.archive.writer import (
    ArchiveWriter,
    WriterOptions,
)
from collector_server.apps.collect.services import (
    TdengineHistoryClient,
    TdenginePointHistoryStore,
)
from collector_server.stream import stream_key
from lib.db import (
    AsyncTdengineClient,
    PoolProfile,
    TdengineAdapter,
    TdengineError,
    TdengineErrorKind,
    TdengineStmt2Batch,
    TimeSeriesEndpoint,
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
)
from timeseries import (
    TDENGINE_POINT_HISTORY_STABLE,
    TDENGINE_VALUE_TEXT_MAX_BYTES,
    point_subtable_name,
    read_value,
)

_LIVE_HOST = os.getenv("TDENGINE_TEST_HOST", "127.0.0.1")  # 测试实例主机
_LIVE_PORT = int(os.getenv("TDENGINE_TEST_PORT", "16041"))  # 测试实例端口
_LIVE_USER = os.getenv("TDENGINE_TEST_USER", "root")  # 测试实例账号
_LIVE_PASSWORD = os.getenv("TDENGINE_TEST_PASSWORD", "taosdata")  # 测试口令
_BASE_TS = datetime(2026, 6, 15, 8, 0, 0, tzinfo=UTC)  # 基准测试时刻
_DB_OPTIONS = (  # 隔离测试库存储调优参数
    "PRECISION 'us' DURATION 10d KEEP 36500d BUFFER 256 COMP 2 "
    "CACHEMODEL 'both' CACHESIZE 64 VGROUPS 4 STT_TRIGGER 2 "
    "MINROWS 100 MAXROWS 4096 WAL_LEVEL 2 WAL_FSYNC_PERIOD 3000"
)
_QUOTED_STR_RE = re.compile(r"'([^']*)'")  # 单引号字面量提取模式
_RANGE_RE = re.compile(r"ts >= (-?\d+) AND ts <= (-?\d+)")  # 区间边界提取模式
# 单子表精确 IN 查询提取模式
_CHILD_IN_RE = re.compile(r"FROM `([^`]+)` WHERE ts IN \(([^)]+)\)")
# 单子表全量有序查询提取模式
_CHILD_ALL_RE = re.compile(r"FROM `([^`]+)` ORDER BY ts ASC")


def _is_tdengine_reachable(host: str, port: int) -> bool:
    """探测目标 TDengine WebSocket 端口是否可达。Args: host, port。"""
    try:
        with socket.create_connection((host, port), timeout=0.5):
            return True
    except OSError:
        return False


def _make_row(
    source_id: UUID,
    *,
    point_code: str = "outlet_temp",
    ts: datetime = _BASE_TS,
    value_num: float | None = 21.5,
    value_text: str | None = None,
    quality: str = "good",
) -> dict[str, Any]:
    """构造单条点位历史测试记录。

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


def _format_utc(ts_us: int) -> str:
    """将微秒时间戳格式化为 TDengine UTC 文本。Args: ts_us。"""
    moment = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(microseconds=ts_us)
    if moment.microsecond:
        return f"{moment:%Y-%m-%d %H:%M:%S.%f} UTC"
    return f"{moment:%Y-%m-%d %H:%M:%S} UTC"


class _OfflineTdengineClient:
    """离线环境下模拟 TDengine 超级表与子表查询写入语义的内存客户端。"""

    def __init__(self) -> None:
        """初始化内存子表与标签存储结构。"""
        self._tables: dict[
            str, dict[int, tuple[float | None, str | None, str]]
        ] = {}
        self._tags: dict[str, tuple[str, str]] = {}

    async def query(
        self, sql: str, *, timeout_s: float | None = None
    ) -> list[dict[str, object]]:
        """执行测试所需的超级表与子表查询。Args: sql, timeout_s。"""
        del timeout_s
        if "COUNT(*) AS cnt" in sql:
            total = sum(len(rows) for rows in self._tables.values())
            return [{"cnt": total}]
        if "LAST(ts) AS last_ts" in sql:
            requested = _QUOTED_STR_RE.findall(sql)
            return [
                {
                    "tbname": name,
                    "last_ts": _format_utc(max(self._tables[name])),
                }
                for name in requested
                if self._tables.get(name)
            ]
        range_match = _RANGE_RE.search(sql)
        if range_match is not None:
            min_us = int(range_match.group(1))
            max_us = int(range_match.group(2))
            requested = _QUOTED_STR_RE.findall(sql)
            return [
                {"tbname": name, "ts": _format_utc(ts_us)}
                for name in requested
                for ts_us in sorted(self._tables.get(name, {}))
                if min_us <= ts_us <= max_us
            ]
        child_in = _CHILD_IN_RE.search(sql)
        if child_in is not None:
            name = child_in.group(1)
            if name not in self._tables:
                raise TdengineError(
                    "表不存在",
                    kind=TdengineErrorKind.TABLE_NOT_FOUND,
                    vendor_code=0x2603,
                )
            wanted = {
                int(item.strip()) for item in child_in.group(2).split(",")
            }
            return [
                {"ts": _format_utc(ts_us)}
                for ts_us in sorted(self._tables[name])
                if ts_us in wanted
            ]
        child_all = _CHILD_ALL_RE.search(sql)
        if child_all is not None:
            name = child_all.group(1)
            if name not in self._tables:
                return []
            source_id_text, point_code = self._tags[name]
            return [
                {
                    "ts": _format_utc(ts_us),
                    "value_num": value_num,
                    "value_text": value_text,
                    "quality": quality,
                    "source_id": source_id_text,
                    "point_code": point_code,
                }
                for ts_us, (value_num, value_text, quality) in sorted(
                    self._tables[name].items()
                )
            ]
        raise AssertionError(f"未支持的离线测试 SQL：{sql}")

    async def stmt2_insert(
        self,
        sql: str,
        batches: Sequence[TdengineStmt2Batch],
        *,
        timeout_s: float | None = None,
    ) -> int:
        """按同主键覆盖语义执行内存 STMT2 写入。

        Args: sql, batches, timeout_s。
        """
        del sql, timeout_s
        affected = 0
        for batch in batches:
            assert batch.table_name is not None
            self._tags[batch.table_name] = (
                str(batch.tags[0].value),
                str(batch.tags[1].value),
            )
            bucket = self._tables.setdefault(batch.table_name, {})
            ts_values = batch.columns[0].values
            num_values = batch.columns[1].values
            text_values = batch.columns[2].values
            qual_values = batch.columns[3].values
            for index, raw_ts in enumerate(ts_values):
                assert isinstance(raw_ts, int)
                raw_num = num_values[index]
                raw_text = text_values[index]
                raw_qual = qual_values[index]
                assert raw_num is None or isinstance(raw_num, float)
                assert raw_text is None or isinstance(raw_text, str)
                assert isinstance(raw_qual, str)
                bucket[raw_ts] = (raw_num, raw_text, raw_qual)
                affected += 1
        return affected


@dataclass(frozen=True)
class _TdengineEnv:
    """封装集成用例使用的 TDengine 客户端与运行模式标识。"""

    client: TdengineHistoryClient
    is_live: bool


async def _fetch_subtable(
    client: TdengineHistoryClient, source_id: UUID, point_code: str
) -> list[dict[str, object]]:
    """按时间升序读回指定测点子表的全部行与标签。

    Args: client, source_id, point_code。
    """
    tb = quote_tdengine_ident(point_subtable_name(source_id, point_code))
    sql = (
        f"SELECT ts, value_num, value_text, quality, source_id, point_code "  # noqa: S608
        f"FROM {tb} ORDER BY ts ASC"
    )
    try:
        return await client.query(sql)
    except TdengineError as error:
        if error.is_table_not_found:
            return []
        raise


@pytest.fixture
async def tdengine_env() -> AsyncIterator[_TdengineEnv]:
    """提供隔离临时库的真实 TDengine 环境，离线时回退至等价内存客户端。"""
    is_live = _is_tdengine_reachable(_LIVE_HOST, _LIVE_PORT)
    if os.getenv("TDENGINE_REQUIRE_LIVE") == "1":
        assert is_live is True
    if not is_live:
        yield _TdengineEnv(client=_OfflineTdengineClient(), is_live=False)
        return

    db_name = f"dt_collector_it_{uuid4().hex[:12]}"
    adapter = TdengineAdapter()
    root_dsn = adapter.build_async_url(
        TimeSeriesEndpoint(
            host=_LIVE_HOST,
            port=_LIVE_PORT,
            user=_LIVE_USER,
            password=_LIVE_PASSWORD,
            database="",
        )
    )
    db_dsn = adapter.build_async_url(
        TimeSeriesEndpoint(
            host=_LIVE_HOST,
            port=_LIVE_PORT,
            user=_LIVE_USER,
            password=_LIVE_PASSWORD,
            database=db_name,
        )
    )
    root_client = AsyncTdengineClient(
        dsn=root_dsn,
        profile=PoolProfile(pool_size=2, statement_timeout_ms=20000),
    )
    db_client = AsyncTdengineClient(
        dsn=db_dsn,
        profile=PoolProfile(pool_size=4, statement_timeout_ms=20000),
    )
    quoted_db = quote_tdengine_ident(db_name)
    quoted_stable = quote_tdengine_ident(TDENGINE_POINT_HISTORY_STABLE)
    try:
        await root_client.execute(
            f"CREATE DATABASE IF NOT EXISTS {quoted_db} {_DB_OPTIONS}"
        )
        await root_client.execute(
            f"CREATE STABLE IF NOT EXISTS {quoted_db}.{quoted_stable} ("
            "`ts` TIMESTAMP, `value_num` DOUBLE, "
            "`value_text` VARCHAR(65000), `quality` VARCHAR(16)"
            ") TAGS (`source_id` VARCHAR(36), `point_code` NCHAR(512))"
        )
        yield _TdengineEnv(client=db_client, is_live=True)
    finally:
        await db_client.dispose()
        await root_client.execute(f"DROP DATABASE IF EXISTS {quoted_db}")
        await root_client.dispose()


@pytest.mark.parametrize(
    ("value_num", "value_text", "expected"),
    [
        (21.5, None, 21.5),
        (1.0, None, 1.0),
        (None, '"running"', "running"),
        (None, "", ""),
        (
            None,
            "x" * TDENGINE_VALUE_TEXT_MAX_BYTES,
            "x" * TDENGINE_VALUE_TEXT_MAX_BYTES,
        ),
        (None, None, None),
    ],
    ids=[
        "number",
        "boolean-as-number",
        "json-text",
        "empty-text",
        "max-text",
        "null",
    ],
)
async def test_tdengine_store_writes_and_reads_back_all_value_types(
    tdengine_env: _TdengineEnv,
    value_num: float | None,
    value_text: str | None,
    expected: object,
) -> None:
    """验证数值、布尔、JSON 文本、空串、上限文本与空值在 TDengine 中无损往返。

    Args: tdengine_env, value_num, value_text, expected。
    """
    source_id = uuid4()
    store = TdenginePointHistoryStore(
        client=tdengine_env.client, batch_rows=1000
    )
    inserted = await store.store(
        [
            _make_row(
                source_id,
                value_num=value_num,
                value_text=value_text,
                quality="uncertain",
            )
        ]
    )
    assert inserted == 1
    rows = await _fetch_subtable(tdengine_env.client, source_id, "outlet_temp")
    assert len(rows) == 1
    raw_num = rows[0]["value_num"]
    raw_text = rows[0]["value_text"]
    assert raw_num is None or isinstance(raw_num, float)
    assert raw_text is None or isinstance(raw_text, str)
    assert read_value(raw_num, raw_text) == expected
    assert rows[0]["quality"] == "uncertain"


async def test_tdengine_store_keep_first_idempotency_intra_and_cross_batch(
    tdengine_env: _TdengineEnv,
) -> None:
    """验证批内重复、跨批全量重复与跨批部分重叠均严格保留首值并准确计数。

    Args: tdengine_env。
    """
    source_id = uuid4()
    store = TdenginePointHistoryStore(
        client=tdengine_env.client, batch_rows=1000
    )
    t1 = _BASE_TS
    t2 = _BASE_TS + timedelta(seconds=5)
    t3 = _BASE_TS + timedelta(seconds=10)

    first_count = await store.store(
        [
            _make_row(source_id, ts=t1, value_num=11.0, quality="good"),
            _make_row(source_id, ts=t1, value_num=99.0, quality="bad"),
            _make_row(source_id, ts=t2, value_num=22.0, quality="good"),
        ]
    )
    assert first_count == 2

    repeat_count = await store.store(
        [
            _make_row(source_id, ts=t1, value_num=88.0),
            _make_row(source_id, ts=t2, value_num=77.0),
        ]
    )
    assert repeat_count == 0

    mixed_count = await store.store(
        [
            _make_row(source_id, ts=t2, value_num=66.0),
            _make_row(source_id, ts=t3, value_num=33.0),
        ]
    )
    assert mixed_count == 1

    rows = await _fetch_subtable(tdengine_env.client, source_id, "outlet_temp")
    assert [row["value_num"] for row in rows] == [11.0, 22.0, 33.0]
    assert [row["quality"] for row in rows] == ["good", "good", "good"]


async def test_tdengine_store_preserves_microsecond_precision(
    tdengine_env: _TdengineEnv,
) -> None:
    """验证相邻 1 微秒记录独立存储并完整保留微秒精度。Args: tdengine_env。"""
    source_id = uuid4()
    store = TdenginePointHistoryStore(
        client=tdengine_env.client, batch_rows=1000
    )
    moments = (
        datetime(2026, 6, 15, 8, 0, 0, 123456, tzinfo=UTC),
        datetime(2026, 6, 15, 8, 0, 0, 123457, tzinfo=UTC),
        datetime(2026, 6, 15, 8, 0, 0, 999999, tzinfo=UTC),
    )
    inserted = await store.store(
        [
            _make_row(source_id, ts=moment, value_num=float(index))
            for index, moment in enumerate(moments)
        ]
    )
    assert inserted == 3

    rows = await _fetch_subtable(tdengine_env.client, source_id, "outlet_temp")
    assert [parse_tdengine_timestamp(row["ts"]) for row in rows] == list(
        moments
    )


async def test_tdengine_store_handles_1970_and_2100_boundaries_and_wide_dedup(
    tdengine_env: _TdengineEnv,
) -> None:
    """验证 1970 与 2100 时间边界写入以及跨越百年批次的 L2 宽窗精确去重。

    Args: tdengine_env。
    """
    source_id = uuid4()
    store = TdenginePointHistoryStore(
        client=tdengine_env.client, batch_rows=1000
    )
    boundaries = (
        datetime(1970, 1, 1, 0, 0, 0, tzinfo=UTC),
        datetime(1970, 1, 1, 0, 0, 0, 1, tzinfo=UTC),
        datetime(1999, 5, 5, 12, 34, 56, 123456, tzinfo=UTC),
        datetime(2026, 6, 15, 8, 0, 0, 1500, tzinfo=UTC),
        datetime(2099, 12, 31, 23, 59, 59, 999999, tzinfo=UTC),
        datetime(2100, 1, 1, 0, 0, 0, tzinfo=UTC),
    )
    assert (
        await store.store(
            [
                _make_row(source_id, ts=moment, value_num=float(index + 1))
                for index, moment in enumerate(boundaries)
            ]
        )
        == 6
    )

    extra = datetime(2099, 6, 1, 0, 0, 0, 500000, tzinfo=UTC)
    wide_inserted = await store.store(
        [
            _make_row(source_id, ts=boundaries[0], value_num=999.0),
            _make_row(source_id, ts=boundaries[3], value_num=888.0),
            _make_row(source_id, ts=extra, value_num=42.0),
        ]
    )
    assert wide_inserted == 1

    rows = await _fetch_subtable(tdengine_env.client, source_id, "outlet_temp")
    expected_moments = sorted([*boundaries, extra])
    assert [
        parse_tdengine_timestamp(row["ts"]) for row in rows
    ] == expected_moments
    by_us = {
        datetime_to_us(parse_tdengine_timestamp(row["ts"])): row["value_num"]
        for row in rows
    }
    assert by_us[datetime_to_us(boundaries[0])] == 1.0
    assert by_us[datetime_to_us(boundaries[3])] == 4.0
    assert by_us[datetime_to_us(extra)] == 42.0


async def test_tdengine_store_routes_case_sensitive_and_special_point_codes(
    tdengine_env: _TdengineEnv,
) -> None:
    """验证大小写敏感与含特殊符号及中文的点位编码路由至独立子表并无损保存标签。

    Args: tdengine_env。
    """
    source_id = uuid4()
    store = TdenginePointHistoryStore(
        client=tdengine_env.client, batch_rows=1000
    )
    codes = ("Temp1", "temp1", "PLC#1=A;B/C(1).x-y'z\\w\"中文")
    assert (
        await store.store(
            [
                _make_row(source_id, point_code=code, value_num=float(index))
                for index, code in enumerate(codes)
            ]
        )
        == 3
    )

    for index, code in enumerate(codes):
        rows = await _fetch_subtable(tdengine_env.client, source_id, code)
        assert len(rows) == 1
        assert rows[0]["value_num"] == float(index)
        assert rows[0]["source_id"] == str(source_id)
        assert rows[0]["point_code"] == code


async def test_tdengine_store_splits_batches_across_batch_rows_limit(
    tdengine_env: _TdengineEnv,
) -> None:
    """验证超过单批上限的记录被分批完整落库。Args: tdengine_env。"""
    source_id = uuid4()
    store = TdenginePointHistoryStore(client=tdengine_env.client, batch_rows=2)
    inserted = await store.store(
        [
            _make_row(
                source_id,
                ts=_BASE_TS + timedelta(seconds=step),
                value_num=float(step),
            )
            for step in range(5)
        ]
    )
    assert inserted == 5
    rows = await _fetch_subtable(tdengine_env.client, source_id, "outlet_temp")
    assert [row["value_num"] for row in rows] == [0.0, 1.0, 2.0, 3.0, 4.0]


async def test_tdengine_store_refuses_illegal_quality_and_oversized_text(
    tdengine_env: _TdengineEnv,
) -> None:
    """验证非法质量位与超长文本被直接拒绝且不产生脏数据。Args: tdengine_env。"""
    source_id = uuid4()
    store = TdenginePointHistoryStore(
        client=tdengine_env.client, batch_rows=1000
    )
    with pytest.raises(ValueError, match="质量位"):
        await store.store([_make_row(source_id, quality="excellent")])
    with pytest.raises(ValueError, match="字节上限"):
        await store.store(
            [
                _make_row(
                    source_id,
                    value_num=None,
                    value_text="a" * (TDENGINE_VALUE_TEXT_MAX_BYTES + 1),
                )
            ]
        )
    assert (
        await _fetch_subtable(tdengine_env.client, source_id, "outlet_temp")
        == []
    )


async def test_archive_writer_isolates_poison_row_against_tdengine(
    tdengine_env: _TdengineEnv, archive_stream: Any
) -> None:
    """验证归档写入器对接 TDengine 时隔离超限毒行并保留同批正常行。

    Args: tdengine_env, archive_stream。
    """
    source_id = uuid4()
    store = TdenginePointHistoryStore(
        client=tdengine_env.client, batch_rows=1000
    )
    writer = ArchiveWriter(
        stream=archive_stream,
        store=store,
        options=WriterOptions(flush_interval_ms=60_000),
    )
    ts_ms = int(_BASE_TS.timestamp() * 1000)
    entry_id = archive_stream.load(
        source_id,
        [
            {
                "point_code": "good_a",
                "value": 12.5,
                "ts_ms": ts_ms,
                "quality": "good",
            },
            {
                "point_code": "poison_big",
                "value": "z" * (TDENGINE_VALUE_TEXT_MAX_BYTES + 100),
                "ts_ms": ts_ms + 1,
                "quality": "good",
            },
            {
                "point_code": "good_b",
                "value": "ok",
                "ts_ms": ts_ms + 2,
                "quality": "uncertain",
            },
        ],
    )

    written = await writer.flush_once()

    assert written == 2
    assert (writer.written, writer.dropped) == (2, 1)
    assert archive_stream.deleted == [(stream_key(source_id), (entry_id,))]
    good_a = await _fetch_subtable(tdengine_env.client, source_id, "good_a")
    good_b = await _fetch_subtable(tdengine_env.client, source_id, "good_b")
    poison = await _fetch_subtable(tdengine_env.client, source_id, "poison_big")
    assert len(good_a) == 1
    assert good_a[0]["value_num"] == 12.5
    assert len(good_b) == 1
    assert read_value(None, str(good_b[0]["value_text"])) == "ok"
    assert poison == []


async def test_tdengine_store_high_volume_fresh_and_replay_idempotency(
    tdengine_env: _TdengineEnv,
) -> None:
    """验证 500 子表批量写入、全量重放判重归零与下一时间窗单调快路径。

    Args: tdengine_env。
    """
    source_id = uuid4()
    store = TdenginePointHistoryStore(
        client=tdengine_env.client, batch_rows=5000
    )
    first_wave = [
        _make_row(
            source_id,
            point_code=f"bulk_{table_idx}",
            ts=_BASE_TS + timedelta(seconds=step),
            value_num=float(table_idx + step),
        )
        for table_idx in range(500)
        for step in range(10)
    ]
    assert await store.store(first_wave) == 5000

    replay_wave = [{**row, "value_num": -1.0} for row in first_wave]
    assert await store.store(replay_wave) == 0

    next_wave = [
        _make_row(
            source_id,
            point_code=f"bulk_{table_idx}",
            ts=_BASE_TS + timedelta(seconds=100 + step),
            value_num=float(1000 + table_idx + step),
        )
        for table_idx in range(500)
        for step in range(10)
    ]
    assert await store.store(next_wave) == 5000

    count_rows = await tdengine_env.client.query(
        f"SELECT COUNT(*) AS cnt FROM `{TDENGINE_POINT_HISTORY_STABLE}`"  # noqa: S608
    )
    assert count_rows[0]["cnt"] == 10000
    sample = await _fetch_subtable(tdengine_env.client, source_id, "bulk_0")
    assert sample[0]["value_num"] == 0.0
    assert sample[-1]["value_num"] == 1009.0
