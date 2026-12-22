"""验证 TDengine 台账记录载荷编码、存储引擎全操作与整列高精度统计契约。"""

from __future__ import annotations

import base64
import os
import uuid
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast

import pytest

from lib.db import (
    AsyncTdengineClient,
    TdengineError,
    TdengineErrorKind,
    TdengineStmt2Batch,
    datetime_to_us,
)
from platform_server.apps.dataset.crud import (
    CollectedRow,
    DatasetRecordStore,
    RecordWindow,
    TdengineRecordStore,
    tdengine_record,
    tdengine_whole_stats,
)
from platform_server.apps.dataset.crud.tdengine_payload import (
    COMPRESS_THRESHOLD_BYTES,
    RAW_FRAME_PREFIX,
    ZLIB_FRAME_PREFIX,
    RecordPayload,
    decode_payload,
    encode_payload,
    pick_keys,
)
from platform_server.apps.dataset.errors import DatasetRecordSlotTaken
from platform_server.apps.dataset.formula.context import WholeStats
from platform_server.apps.dataset.models import DatasetRecord
from timeseries import dataset_subtable_name
from unit.test_tdengine_history import _project_select_rows

TABLE_A = uuid.UUID("0192f0c0-0000-7000-8000-00000000b001")  # 测试台账甲
TABLE_B = uuid.UUID("0192f0c0-0000-7000-8000-00000000b002")  # 测试台账乙
BASE_TS = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)  # 基准时刻


class _FakeTdengineClient:
    """支持录制查询、写语句与 STMT2 批写的 TDengine 客户端测试桩。"""

    def __init__(
        self,
        *,
        on_query: Callable[[str], list[dict[str, object]]] | None = None,
        on_execute: Callable[[str], int] | None = None,
    ) -> None:
        """初始化查询与执行回调。Args: on_query, on_execute。"""
        self._on_query = on_query or (lambda _sql: [])
        self._on_execute = on_execute or (lambda _sql: 0)
        self.queries: list[str] = []
        self.executes: list[str] = []
        self.stmt2_calls: list[tuple[str, tuple[TdengineStmt2Batch, ...]]] = []

    async def query_rows(
        self, sql: str, *, timeout_s: float | None = None
    ) -> tuple[tuple[str, ...], list[tuple[object, ...]]]:
        """录制查询并返回按列清单投影的元组行。Args: sql, timeout_s。"""
        del timeout_s
        self.queries.append(sql)
        return _project_select_rows(sql, self._on_query(sql))

    async def query(
        self, sql: str, *, timeout_s: float | None = None
    ) -> list[dict[str, object]]:
        """录制查询并返回预设结果。Args: sql, timeout_s。"""
        del timeout_s
        self.queries.append(sql)
        return self._on_query(sql)

    async def execute(self, sql: str, *, timeout_s: float | None = None) -> int:
        """录制写语句并返回影响行数。Args: sql, timeout_s。"""
        del timeout_s
        self.executes.append(sql)
        return self._on_execute(sql)

    async def stmt2_insert(
        self,
        sql: str,
        batches: Sequence[TdengineStmt2Batch],
        *,
        timeout_s: float | None = None,
    ) -> int:
        """录制 STMT2 批写调用并返回提交行数。Args: sql, batches, timeout_s。"""
        del timeout_s
        snapshot = tuple(batches)
        self.stmt2_calls.append((sql, snapshot))
        return sum(len(batch.columns[0].values) for batch in snapshot)


def _store_with(
    *,
    on_query: Callable[[str], list[dict[str, object]]] | None = None,
    on_execute: Callable[[str], int] | None = None,
    max_batch_rows: int = 5000,
) -> tuple[TdengineRecordStore, _FakeTdengineClient]:
    """构造绑定客户端替身的台账记录存储引擎。

    Args: on_query, on_execute, max_batch_rows。
    """
    client = _FakeTdengineClient(on_query=on_query, on_execute=on_execute)
    store = TdengineRecordStore(
        cast("AsyncTdengineClient", client), max_batch_rows=max_batch_rows
    )
    return store, client


def _row_dict(
    row_id: uuid.UUID,
    ts: datetime,
    payload: RecordPayload,
    *,
    source: str = "manual",
    created_by: str | None = "u1",
    created_by_name: str | None = "操作员",
) -> dict[str, object]:
    """构造模拟 TDengine 返回的完整台账行字典。

    Args: row_id, ts, payload, source, created_by, created_by_name。
    """
    return {
        "ts": ts.isoformat(),
        "row_id": str(row_id),
        "payload": encode_payload(payload),
        "has_overrides": payload.overrides is not None,
        "source": source,
        "created_by": created_by,
        "created_by_name": created_by_name,
        "created_at": ts.isoformat(),
        "updated_at": ts.isoformat(),
    }


def _missing_table_error() -> TdengineError:
    """构造子表不存在的驱动错误实例。"""
    return TdengineError(
        "Table does not exist [0x2603]",
        kind=TdengineErrorKind.TABLE_NOT_FOUND,
        vendor_code=0x2603,
    )


def test_payload_adaptive_compression_limits_and_pick_keys() -> None:
    """验证载荷自适应压缩帧、显式空值保留、超限拒写与键投影语义。"""
    small = RecordPayload(
        values={"a": 1, "b": None},
        overrides={"a": {"v": 2}},
        computed={"c": None},
        compute_error={},
        samples={"a": 3},
    )
    framed_small = encode_payload(small)
    assert framed_small[:1] == RAW_FRAME_PREFIX
    assert decode_payload(framed_small) == small
    assert decode_payload(bytearray(framed_small)) == small
    assert decode_payload(memoryview(framed_small)) == small

    large = RecordPayload(
        values={f"col_{index:04d}": float(index) for index in range(1200)},
        overrides=None,
        computed={"sum_all": 719400.0},
    )
    framed_large = encode_payload(large)
    assert framed_large[:1] == ZLIB_FRAME_PREFIX
    assert len(framed_large) < 10_000
    assert decode_payload(framed_large) == large

    incompressible = base64.b64encode(os.urandom(72_000)).decode("ascii")
    with pytest.raises(ValueError, match="超过 TDengine 单行上限"):
        encode_payload(RecordPayload(values={"blob": incompressible}))

    assert len(framed_small) <= COMPRESS_THRESHOLD_BYTES + 1
    with pytest.raises(ValueError, match="不能为空"):
        decode_payload(b"")
    with pytest.raises(ValueError, match="未知的台账载荷帧头"):
        decode_payload(b"\x02{}")
    with pytest.raises(ValueError, match="顶层结构必须为对象"):
        decode_payload(b"\x00[]")
    with pytest.raises(TypeError, match="不支持的台账载荷类型"):
        decode_payload(123)

    assert pick_keys({"a": None, "b": 1}, frozenset({"a"})) == {"a": None}
    assert pick_keys({"b": 1}, frozenset({"a"})) is None
    assert pick_keys(None, frozenset({"a"})) is None


async def test_store_insert_save_delete_one_preserves_same_us_peers() -> None:
    """验证主键冲突检测、同微秒同伴回插、单表删除与缺表优雅空返。"""
    rid1 = uuid.uuid4()
    rid2 = uuid.uuid4()
    rid3 = uuid.uuid4()
    tb = dataset_subtable_name(TABLE_A)
    peer_row = _row_dict(rid2, BASE_TS, RecordPayload(values={"v": 99}))
    target_row = _row_dict(rid1, BASE_TS, RecordPayload(values={"v": 1}))

    def on_query(sql: str) -> list[dict[str, object]]:
        """按 SQL 返回冲突检查、同刻同伴与计数模拟结果。Args: sql。"""
        if f"WHERE ts = {datetime_to_us(BASE_TS)} AND row_id =" in sql:
            return [{"row_id": str(rid1)}] if str(rid1) in sql else []
        if f"WHERE ts = {datetime_to_us(BASE_TS)}" in sql:
            return [target_row, peer_row]
        if "COUNT(*) AS cnt" in sql:
            return [{"cnt": 2}]
        return []

    store, client = _store_with(on_query=on_query, max_batch_rows=1)
    assert isinstance(store, DatasetRecordStore)

    dup = DatasetRecord(
        table_id=TABLE_A,
        ts=BASE_TS,
        row_id=rid1,
        values_json={"v": 1},
        source="manual",
    )
    with pytest.raises(DatasetRecordSlotTaken):
        await store.insert_one(dup)

    fresh = DatasetRecord(
        table_id=TABLE_A,
        ts=BASE_TS,
        row_id=rid2,
        values_json={"v": 2},
        source="manual",
    )
    await store.insert_one(fresh)
    await store.save_one(fresh)
    await store.save_many([])
    await store.save_many([dup, fresh])
    assert len(client.stmt2_calls) == 4

    await store.delete_one(dup)
    expected_delete = (
        f"DELETE FROM `{tb}` WHERE ts = {datetime_to_us(BASE_TS)}"  # noqa: S608
    )
    assert any(expected_delete in sql for sql in client.executes)
    assert client.stmt2_calls[-1][1][0].columns[1].values == [str(rid2)]

    absent = DatasetRecord(
        table_id=TABLE_A,
        ts=BASE_TS,
        row_id=rid3,
        values_json={"v": 3},
        source="manual",
    )
    before_execs = len(client.executes)
    await store.delete_one(absent)
    assert len(client.executes) == before_execs

    assert await store.delete_by_table(TABLE_A) == 2
    assert f"DROP TABLE IF EXISTS `{tb}`" in client.executes[-1]

    def missing_query(_sql: str) -> list[dict[str, object]]:
        """模拟子表不存在查询错误。Args: _sql。"""
        raise _missing_table_error()

    def missing_exec(_sql: str) -> int:
        """模拟子表不存在写错误。Args: _sql。"""
        raise _missing_table_error()

    missing_store, missing_client = _store_with(
        on_query=missing_query, on_execute=missing_exec
    )
    assert await missing_store.has_rows(TABLE_A) is False
    assert await missing_store.count_by_table(TABLE_A) == 0
    assert await missing_store.delete_by_table(TABLE_A) == 0
    assert missing_client.executes == []
    assert await missing_store.oldest_ts(TABLE_A) is None
    assert (
        await missing_store.delete_window(
            table_id=TABLE_A,
            from_ts=BASE_TS,
            to_ts=BASE_TS + timedelta(days=1),
        )
        == 0
    )


async def test_store_queries_paging_upsert_and_retention(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批量最新查、多页键集扫描、抽列、采集幂等合并与保留期维护。

    Args: monkeypatch。
    """
    rid1 = uuid.uuid4()
    rid2 = uuid.uuid4()
    tb_a = dataset_subtable_name(TABLE_A)
    existing = _row_dict(
        rid1,
        BASE_TS,
        RecordPayload(
            values={"meter": 10.0, "note": "人工备注"},
            overrides={"meter": {"v": 15.0}},
            computed={"double": 30.0},
            compute_error={"err": "none"},
            samples={"meter": 2},
        ),
        source="collect",
        created_by="seed",
        created_by_name="初始化",
    )
    second = _row_dict(
        rid2,
        BASE_TS + timedelta(minutes=1),
        RecordPayload(values={"meter": 12.0}),
    )

    def on_query(sql: str) -> list[dict[str, object]]:
        """响应批量最新、多页扫描、抽列与首时查询。Args: sql。"""
        result: list[dict[str, object]] = [existing]
        if "PARTITION BY tbname" in sql:
            result = [
                {
                    "tbname": tb_a,
                    **{
                        f"last_row({key})": value
                        for key, value in existing.items()
                    },
                }
            ]
        elif "SELECT FIRST(ts) AS oldest" in sql:
            result = [{"oldest": BASE_TS.isoformat()}]
        elif "SELECT ts, row_id, payload FROM" in sql:
            result = [
                {
                    "ts": (BASE_TS + timedelta(minutes=1)).isoformat(),
                    "row_id": str(rid2),
                    "payload": second["payload"],
                },
                {
                    "ts": BASE_TS.isoformat(),
                    "row_id": str(rid1),
                    "payload": existing["payload"],
                },
            ]
        elif "ORDER BY ts DESC" in sql:
            result = [second, existing]
        elif "ORDER BY ts ASC" in sql:
            result = [existing, second]
        return result

    store, client = _store_with(on_query=on_query, on_execute=lambda _sql: 3)
    latest_map = await store.latest_by_tables([TABLE_A, TABLE_B])
    assert set(latest_map) == {TABLE_A}
    assert await store.latest_by_tables([]) == {}

    one = await store.get_one(table_id=TABLE_A, row_id=rid1, ts=BASE_TS)
    assert one is not None
    assert one.row_id == rid1
    assert (
        len(
            await store.legacy_matches(
                table_id=TABLE_A, row_id=rid1, millisecond=BASE_TS
            )
        )
        == 1
    )
    assert await store.latest(TABLE_A) is not None
    assert "SELECT LAST_ROW(" in client.queries[-1]

    monkeypatch.setattr(tdengine_record, "SCAN_PAGE_ROWS", 1)
    assert (
        len(await store.scan_newest(window=RecordWindow(TABLE_A), limit=1)) == 2
    )
    assert (
        len(await store.scan_oldest(window=RecordWindow(TABLE_A), limit=1)) == 2
    )
    assert (
        len(
            await store.scan_newest_picked(
                window=RecordWindow(TABLE_A), keys=["meter"], limit=1
            )
        )
        == 2
    )
    scan_queries = [sql for sql in client.queries if "ORDER BY ts" in sql]
    assert scan_queries
    assert all(
        "row_id DESC" not in sql and "row_id ASC" not in sql
        for sql in scan_queries
    )
    assert all(" OR " not in sql for sql in scan_queries)
    assert await store.scan_newest(window=RecordWindow(TABLE_A), limit=-1) == []
    assert await store.scan_oldest(window=RecordWindow(TABLE_A), limit=-1) == []
    assert (
        await store.scan_newest_picked(
            window=RecordWindow(TABLE_A), keys=["meter"], limit=-1
        )
        == []
    )
    assert await store.list_before(window=RecordWindow(TABLE_A), limit=0) == []

    window = RecordWindow(
        table_id=TABLE_A,
        since=BASE_TS,
        until=BASE_TS + timedelta(hours=1),
        after=BASE_TS - timedelta(seconds=1),
        before=BASE_TS + timedelta(hours=2),
        exclude_row_id=rid2,
        has_overrides=True,
        after_key=(BASE_TS + timedelta(minutes=1), rid2),
        past_key=(BASE_TS - timedelta(minutes=1), rid2),
        sources=("collect", "manual"),
    )
    assert await store.has_rows_in(window) is True
    assert await store.has_rows_after(table_id=TABLE_A, ts=BASE_TS) is True
    assert await store.has_other_rows(table_id=TABLE_A, row_id=rid2) is True
    assert "has_overrides = true" in client.queries[-3]

    await store.upsert_collected(table_id=TABLE_A, rows=[], manual_keys=[])
    await store.upsert_collected(
        table_id=TABLE_A,
        rows=[
            CollectedRow(
                ts=BASE_TS,
                row_id=rid1,
                values={"meter": 18.0},
                samples={"meter": 2},
            ),
            CollectedRow(
                ts=BASE_TS,
                row_id=rid1,
                values={"meter": 20.0, "note": "不应覆盖"},
                samples={"meter": 5, "extra": 1},
            ),
            CollectedRow(
                ts=BASE_TS + timedelta(hours=1),
                row_id=rid2,
                values={"meter": 30.0},
                samples={"meter": 4},
            ),
        ],
        manual_keys=["note"],
    )
    batch = client.stmt2_calls[-1][1][0]
    merged_existing = decode_payload(batch.columns[2].values[0])
    assert merged_existing.values == {"meter": 20.0, "note": "人工备注"}
    assert merged_existing.overrides == {"meter": {"v": 15.0}}
    assert merged_existing.computed == {"double": 30.0}
    assert merged_existing.samples == {"meter": 5, "extra": 1}

    assert await store.oldest_ts(TABLE_A) == BASE_TS
    assert all("MIN(" not in sql for sql in client.queries)
    assert (
        await store.delete_window(
            table_id=TABLE_A,
            from_ts=BASE_TS,
            to_ts=BASE_TS + timedelta(days=1),
        )
        == 3
    )
    assert (
        await store.delete_window(
            table_id=TABLE_A, from_ts=BASE_TS, to_ts=BASE_TS
        )
        == 0
    )
    assert (
        await store.chunks_in_span(
            since=BASE_TS, until=BASE_TS + timedelta(days=1)
        )
        == []
    )
    await store.reindex_chunk("ignored")


async def test_whole_stats_layer_masking_paging_and_missing_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证整列统计分层遮蔽、多页键集翻页、高精度求和与缺表返回空。

    Args: monkeypatch。
    """
    page_one = [
        {
            "ts": BASE_TS.isoformat(),
            "row_id": str(uuid.uuid4()),
            "payload": encode_payload(
                RecordPayload(
                    values={"a": 100.0, "b": "  \u3000١٢٣  ", "big": 1e250},
                    overrides={"a": {"v": 200.0}},
                    computed={"a": None},
                )
            ),
        },
        {
            "ts": (BASE_TS + timedelta(minutes=1)).isoformat(),
            "row_id": str(uuid.uuid4()),
            "payload": encode_payload(
                RecordPayload(
                    values={"a": 50.0, "b": True, "big": 2e250},
                    overrides={"a": {"v": None}},
                )
            ),
        },
    ]
    page_two = [
        {
            "ts": (BASE_TS + timedelta(minutes=2)).isoformat(),
            "row_id": str(uuid.uuid4()),
            "payload": encode_payload(
                RecordPayload(
                    values={"a": 10.0, "b": "文本"},
                    overrides={"a": {"v": 25.0}},
                )
            ),
        }
    ]
    calls = 0

    def on_query(_sql: str) -> list[dict[str, object]]:
        """按页次返回测试行。Args: _sql。"""
        nonlocal calls
        calls += 1
        return page_one if calls == 1 else page_two

    monkeypatch.setattr(tdengine_whole_stats, "WHOLE_STATS_PAGE_ROWS", 2)
    store, client = _store_with(on_query=on_query)
    stats = await store.whole_stats(
        table_id=TABLE_A,
        keys=["a", "b", "big", "absent"],
        exclude_row_id=uuid.uuid4(),
    )
    assert calls == 2
    assert "ORDER BY ts ASC" in client.queries[0]
    assert "row_id ASC" not in client.queries[0]
    assert "ts >=" in client.queries[1]
    assert stats["a"].count == 2
    assert stats["a"].total == Decimal("75.0")
    assert stats["b"].count == 2
    assert stats["b"].non_numeric_count == 1
    assert stats["b"].total == Decimal("124")
    assert stats["big"].average() == pytest.approx(1.5e250)
    assert stats["absent"].present_count == 0
    assert await store.whole_stats(table_id=TABLE_A, keys=[]) == {}

    empty_store, _ = _store_with(on_query=lambda _sql: [])
    assert await empty_store.whole_stats(table_id=TABLE_A, keys=["a"]) == {}

    def missing(_sql: str) -> list[dict[str, object]]:
        """模拟子表不存在错误。Args: _sql。"""
        raise _missing_table_error()

    missing_store, _ = _store_with(on_query=missing)
    assert await missing_store.whole_stats(table_id=TABLE_A, keys=["a"]) == {}


async def test_scan_same_us_tail_tie_and_head_drain_order_exact(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单列排序扫描在同微秒尾截断补扫与首页排空下的精确复合主键顺序。

    Args: monkeypatch。
    """
    rid1 = uuid.UUID("00000000-0000-7000-8000-000000000001")
    rid2 = uuid.UUID("00000000-0000-7000-8000-000000000002")
    rid3 = uuid.UUID("00000000-0000-7000-8000-000000000003")
    rid4 = uuid.UUID("00000000-0000-7000-8000-000000000004")
    older_ts = BASE_TS - timedelta(seconds=1)
    all_rows = [
        _row_dict(rid1, BASE_TS, RecordPayload(values={"n": 1})),
        _row_dict(rid2, BASE_TS, RecordPayload(values={"n": 2})),
        _row_dict(rid3, BASE_TS, RecordPayload(values={"n": 3})),
        _row_dict(rid4, older_ts, RecordPayload(values={"n": 4})),
    ]

    def on_query(sql: str) -> list[dict[str, object]]:
        """模拟仅按 ts 排序的页输出并验证同刻补扫。Args: sql。"""
        ts_base = datetime_to_us(BASE_TS)
        result: list[dict[str, object]] = []
        if f"WHERE ts = {ts_base}" in sql:
            peers = [
                row for row in all_rows if row["ts"] == BASE_TS.isoformat()
            ]
            if f"row_id < '{rid3}'" in sql:
                result = [
                    row for row in peers if str(row["row_id"]) < str(rid3)
                ]
            elif f"row_id > '{rid1}'" in sql:
                result = [
                    row for row in peers if str(row["row_id"]) > str(rid1)
                ]
            else:
                result = peers
        elif f"ts < {ts_base}" in sql:
            result = [all_rows[3]]
        elif "ORDER BY ts DESC" in sql:
            limit_num = int(sql.rsplit("LIMIT ", 1)[1])
            result = all_rows[:limit_num]
        elif "ORDER BY ts ASC" in sql and f"ts > {ts_base}" not in sql:
            limit_num = int(sql.rsplit("LIMIT ", 1)[1])
            ordered_asc = (
                [all_rows[2], all_rows[1], all_rows[0]]
                if f"ts >= {ts_base}" in sql
                else [all_rows[3], all_rows[2], all_rows[1], all_rows[0]]
            )
            result = ordered_asc[:limit_num]
        return result

    monkeypatch.setattr(tdengine_record, "SCAN_PAGE_ROWS", 1)
    store, _ = _store_with(on_query=on_query)
    desc_rows = await store.scan_newest(window=RecordWindow(TABLE_A), limit=3)
    assert [row.row_id for row in desc_rows] == [rid3, rid2, rid1, rid4]

    asc_rows = await store.scan_oldest(
        window=RecordWindow(TABLE_A, past_key=(BASE_TS, rid1)), limit=3
    )
    assert [row.row_id for row in asc_rows] == [rid2, rid3]


async def test_whole_stats_fast_accumulator_parity_and_same_us_drain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证可变整列累加器与标准 WholeStats.fold 逐位一致及同微秒满页排空。

    Args: monkeypatch。
    """
    edge_values: list[object] = [
        None,
        "",
        "  \u3000\t ",
        0,
        42,
        10**20,
        10**400,
        -3.25,
        1.7e308,
        1.7e308,
        True,
        False,
        "12.5",
        "nan",
        "inf",
        "-inf",
        "abc",
        ["nested"],
        {"k": 1},
    ]
    expected = WholeStats()
    for sample in edge_values:
        expected = expected.fold(sample)

    same_ts_rows = [
        {
            "ts": BASE_TS.isoformat(),
            "row_id": str(uuid.uuid4()),
            "payload": encode_payload(RecordPayload(values={"x": sample})),
        }
        for sample in edge_values
    ]
    next_ts_row = {
        "ts": (BASE_TS + timedelta(seconds=1)).isoformat(),
        "row_id": str(uuid.uuid4()),
        "payload": encode_payload(RecordPayload(values={"x": 0.25})),
    }
    expected = expected.fold(0.25)

    def on_query(sql: str) -> list[dict[str, object]]:
        """模拟满页同微秒触发单微秒补扫并严格推进至下一微秒。Args: sql。"""
        base_us = datetime_to_us(BASE_TS)
        if f"WHERE ts = {base_us}" in sql:
            return same_ts_rows
        if f"ts > {base_us}" in sql:
            return [next_ts_row]
        return same_ts_rows[:3]

    monkeypatch.setattr(tdengine_whole_stats, "WHOLE_STATS_PAGE_ROWS", 3)
    store, _ = _store_with(on_query=on_query)
    stats = await store.whole_stats(table_id=TABLE_A, keys=["x"])
    actual = stats["x"]
    assert actual.minimum == expected.minimum
    assert actual.maximum == expected.maximum
    assert actual.total == expected.total
    assert actual.count == expected.count
    assert actual.non_numeric_count == expected.non_numeric_count
    assert actual.present_count == expected.present_count
    assert actual.total is not None
    assert str(actual.total).startswith("34000000")
    assert str(actual.total).endswith("100000000000000000052.50")
