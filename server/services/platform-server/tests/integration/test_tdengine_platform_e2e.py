"""验证点位历史四路只读消费与台账记录全生命周期的真实 TDengine 集成契约。"""

from __future__ import annotations

import os
import socket
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast
from zoneinfo import ZoneInfo

import pytest

from integration.tdengine_e2e_fakes import OfflinePlatformTdengineClient
from lib.db import (
    AsyncTdengineClient,
    PoolProfile,
    TdengineColumnParam,
    TdengineStmt2Batch,
    TdengineTagParam,
    datetime_to_us,
)
from lib.web import CursorParams
from platform_server.apps.collect.schemas import AggregateIn
from platform_server.apps.collect.services import (
    TdengineHistorySource,
    history_service,
)
from platform_server.apps.collect.services.point_catalog import PointSpec
from platform_server.apps.collect.services.tdengine_buckets import (
    align_timescale_bucket,
)
from platform_server.apps.dataset.crud import (
    CollectedRow,
    RecordWindow,
    TdengineRecordStore,
    tdengine_record,
)
from platform_server.apps.dataset.errors import DatasetRecordSlotTaken
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.dataset.services.aggregate import (
    BucketWindow,
    PointColumn,
    aggregate_cells,
)
from platform_server.apps.dataset.services.bucket_grid import BucketGrid
from platform_server.apps.report.schemas.collect_source import (
    ReportCollectPoint,
    ReportCollectSource,
)
from platform_server.apps.report.services.collect_source import (
    CollectPorts,
    fetch_collect_sources,
)
from timeseries import (
    TDENGINE_DATASET_RECORDS_STABLE,
    TDENGINE_POINT_HISTORY_STABLE,
    point_subtable_name,
)

_TD_HOST = os.environ.get("TDENGINE_TEST_HOST", "127.0.0.1")  # 测试实例主机
_TD_PORT = int(os.environ.get("TDENGINE_TEST_PORT", "16041"))  # 测试实例端口
_TD_USER = os.environ.get("TDENGINE_TEST_USER", "root")  # 测试实例用户名
_TD_PASS = os.environ.get("TDENGINE_TEST_PASSWORD", "taosdata")  # 测试口令

_POINT_INSERT_SQL = (  # 点位历史 STMT2 写入模板
    f"INSERT INTO ? USING `{TDENGINE_POINT_HISTORY_STABLE}` TAGS (?, ?) "  # noqa: S608
    "VALUES (?, ?, ?, ?)"
)
_E2E_POOL = PoolProfile(  # 端到端测试连接池配置
    pool_size=4,
    max_overflow=0,
    connect_timeout_s=5.0,
    statement_timeout_ms=15_000,
)


def _is_tdengine_reachable(host: str, port: int) -> bool:
    """探测目标 TDengine WebSocket 端口是否可达。Args: host, port。"""
    try:
        with socket.create_connection((host, port), timeout=0.5):
            return True
    except OSError:
        return False


@asynccontextmanager
async def _ephemeral_tdengine_db() -> AsyncIterator[AsyncTdengineClient]:
    """创建隔离临时 TDengine 库与双超级表，无实例时回退等价内存替身。"""
    is_live = _is_tdengine_reachable(_TD_HOST, _TD_PORT)
    if os.getenv("TDENGINE_REQUIRE_LIVE") == "1":
        assert is_live is True
    if not is_live:
        yield cast("AsyncTdengineClient", OfflinePlatformTdengineClient())
        return
    db_name = f"dt_plat_e2e_{uuid.uuid4().hex[:10]}"
    base = f"taosws://{_TD_USER}:{_TD_PASS}@{_TD_HOST}:{_TD_PORT}"
    root = AsyncTdengineClient(dsn=base, profile=_E2E_POOL)
    client = AsyncTdengineClient(dsn=f"{base}/{db_name}", profile=_E2E_POOL)
    try:
        assert await root.ping() is True
        await root.execute(
            f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
            "PRECISION 'us' DURATION 10d KEEP 36500d BUFFER 64 COMP 2 "
            "CACHEMODEL 'both' CACHESIZE 16 VGROUPS 2"
        )
        await client.execute(
            f"CREATE STABLE IF NOT EXISTS `{TDENGINE_POINT_HISTORY_STABLE}` ("
            "`ts` TIMESTAMP, `value_num` DOUBLE, `value_text` VARCHAR(65000), "
            "`quality` VARCHAR(16)) TAGS ("
            "`source_id` VARCHAR(36), `point_code` NCHAR(512))"
        )
        await client.execute(
            f"CREATE STABLE IF NOT EXISTS `{TDENGINE_DATASET_RECORDS_STABLE}` ("
            "`ts` TIMESTAMP, `row_id` VARCHAR(36) PRIMARY KEY, "
            "`payload` VARBINARY(64000), `has_overrides` BOOL, "
            "`source` VARCHAR(16), `created_by` VARCHAR(128), "
            "`created_by_name` NCHAR(128), `created_at` TIMESTAMP, "
            "`updated_at` TIMESTAMP) TAGS (`table_id` VARCHAR(36))"
        )
        yield client
    finally:
        await client.dispose()
        await root.execute(f"DROP DATABASE IF EXISTS `{db_name}`")
        await root.dispose()


async def _seed_point(
    client: AsyncTdengineClient,
    source_id: uuid.UUID,
    point_code: str,
    samples: list[tuple[datetime, float | None, str | None, str]],
) -> None:
    """向测试库写入单个测点的有序样本序列。

    Args: client, source_id, point_code, samples。
    """
    ordered = sorted(samples, key=lambda item: item[0])
    batch = TdengineStmt2Batch(
        table_name=point_subtable_name(source_id, point_code),
        tags=(
            TdengineTagParam("varchar", str(source_id)),
            TdengineTagParam("nchar", point_code),
        ),
        columns=(
            TdengineColumnParam(
                "timestamp_us", [datetime_to_us(item[0]) for item in ordered]
            ),
            TdengineColumnParam("double", [item[1] for item in ordered]),
            TdengineColumnParam("varchar", [item[2] for item in ordered]),
            TdengineColumnParam("varchar", [item[3] for item in ordered]),
        ),
    )
    await client.stmt2_insert(_POINT_INSERT_SQL, (batch,))


async def test_tdengine_history_four_consumers_buckets_and_dst_e2e() -> None:
    """在真实 TDengine 上端到端验证历史四路消费、十组桶对齐与夏令时归并。"""
    async with _ephemeral_tdengine_db() as client:
        source = TdengineHistorySource(client=client)
        sid = uuid.uuid4()
        t0 = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)
        moment = datetime(2026, 8, 24, 3, 17, 43, 512_000, tzinfo=UTC)

        await _seed_point(
            client,
            sid,
            "Temp1",
            [
                (t0 - timedelta(hours=1), 100.0, None, "good"),
                (t0 + timedelta(minutes=10), 110.0, None, "good"),
                (t0 + timedelta(minutes=50), 130.0, None, "good"),
                (t0 + timedelta(hours=1, minutes=5), None, '"启动"', "good"),
                (t0 + timedelta(hours=1, minutes=20), None, '"运行"', "good"),
                (t0 + timedelta(hours=2, minutes=10), 155.0, None, "good"),
                (moment, 42.5, None, "good"),
            ],
        )
        await _seed_point(
            client,
            sid,
            "temp1",
            [
                (t0 + timedelta(minutes=10), 9.0, None, "uncertain"),
                (t0 + timedelta(minutes=30), 3.0, None, "good"),
            ],
        )

        latest_upper = await history_service.latest_record(
            source, f"{sid}:Temp1"
        )
        latest_lower = await history_service.latest_record(
            source, f"{sid}:temp1"
        )
        assert latest_upper is not None
        assert latest_upper.value == 42.5
        assert latest_lower is not None
        assert latest_lower.value == 3.0
        assert (
            await history_service.latest_record(source, f"{sid}:NoSuchPoint")
            is None
        )

        batch_latest = await history_service.latest_records(
            source, [f"{sid}:Temp1", f"{sid}:temp1", f"{sid}:NoSuchPoint"]
        )
        assert set(batch_latest) == {f"{sid}:Temp1", f"{sid}:temp1"}
        assert batch_latest[f"{sid}:Temp1"].value == 42.5

        query = history_service.build_query(
            node_keys=[f"{sid}:Temp1", f"{sid}:temp1"],
            range_start=t0,
            range_end=t0 + timedelta(hours=4),
        )
        collected_ts: list[tuple[datetime, str]] = []
        cursor: str | None = None
        while True:
            page = await history_service.read_history(
                source, query=query, page=CursorParams(limit=3, after=cursor)
            )
            collected_ts.extend((item.ts, item.node_key) for item in page.items)
            if not page.has_more:
                break
            cursor = page.next
        assert len(collected_ts) == 8
        assert collected_ts == sorted(collected_ts)

        for interval_ms, tz_name, expected_iso in (
            (1_000, "Asia/Shanghai", "2026-08-24T03:17:43+00:00"),
            (7_000, "Asia/Shanghai", "2026-08-24T03:17:43+00:00"),
            (11_000, "Asia/Shanghai", "2026-08-24T03:17:33+00:00"),
            (90_000, "Asia/Shanghai", "2026-08-24T03:16:30+00:00"),
            (420_000, "Asia/Shanghai", "2026-08-24T03:12:00+00:00"),
            (3_600_000, "Asia/Shanghai", "2026-08-24T03:00:00+00:00"),
            (25_200_000, "Asia/Shanghai", "2026-08-23T23:00:00+00:00"),
            (86_400_000, "Asia/Shanghai", "2026-08-23T16:00:00+00:00"),
            (420_000, "UTC", "2026-08-24T03:16:00+00:00"),
            (86_400_000, "America/New_York", "2026-08-23T04:00:00+00:00"),
        ):
            interval_s = interval_ms // 1_000
            rows = await source.aggregate_buckets(
                window=history_service._window(
                    history_service.build_query(
                        node_keys=[f"{sid}:Temp1"],
                        range_start=moment - timedelta(seconds=1),
                        range_end=moment + timedelta(seconds=1),
                    ),
                    row_limit=10,
                ),
                aggregate="avg",
                interval=timedelta(seconds=interval_s),
                timezone=tz_name,
            )
            assert len(rows) == 1
            assert rows[0]["bucket_start"] == datetime.fromisoformat(
                expected_iso
            )

        nk = f"{sid}:Temp1"
        cols = [
            PointColumn(agg, nk, agg, sid, "Temp1")
            for agg in (
                "avg",
                "min",
                "max",
                "sum",
                "count",
                "first",
                "last",
                "delta",
            )
        ]
        cells = await aggregate_cells(
            source,
            columns=cols,
            window=BucketWindow(
                starts=(t0, t0 + timedelta(hours=1), t0 + timedelta(hours=2)),
                interval=timedelta(hours=1),
                timezone="Asia/Shanghai",
            ),
        )
        assert cells[t0]["avg"].value == 120.0
        assert cells[t0]["delta"].value == 30.0
        assert cells[t0 + timedelta(hours=1)]["first"].value == '"启动"'
        assert cells[t0 + timedelta(hours=1)]["last"].value == '"运行"'
        assert cells[t0 + timedelta(hours=1)]["avg"].value is None
        assert cells[t0 + timedelta(hours=2)]["delta"].value == 25.0

        autumn_start = datetime(2026, 11, 1, 4, 0, tzinfo=UTC)
        autumn_samples = [
            (
                autumn_start + timedelta(minutes=15 * step),
                float(step + 1),
                None,
                "good",
            )
            for step in range(20)
        ]
        await _seed_point(
            client,
            sid,
            "dst_pt",
            [
                (datetime(2026, 3, 8, 6, 30, tzinfo=UTC), 10.0, None, "good"),
                (datetime(2026, 3, 8, 7, 0, tzinfo=UTC), 20.0, None, "good"),
                *autumn_samples,
            ],
        )
        spring_gap = await source.aggregate_buckets(
            history_service._window(
                history_service.build_query(
                    node_keys=[f"{sid}:dst_pt"],
                    range_start=datetime(2026, 3, 8, 7, 0, tzinfo=UTC),
                    range_end=datetime(2026, 3, 8, 7, 1, tzinfo=UTC),
                ),
                row_limit=10,
            ),
            aggregate="avg",
            interval=timedelta(seconds=11),
            timezone="America/New_York",
        )
        assert spring_gap[0]["bucket_start"] == align_timescale_bucket(
            datetime(2026, 3, 8, 7, 0, tzinfo=UTC),
            timedelta(seconds=11),
            ZoneInfo("America/New_York"),
        )

        autumn_15m = await history_service.aggregate_history(
            source,
            payload=AggregateIn(
                node_keys=[f"{sid}:dst_pt"],
                range_start=autumn_start,
                range_end=autumn_start + timedelta(hours=5),
                interval="15m",
                aggregate="avg",
                timezone="America/New_York",
            ),
            default_timezone="America/New_York",
        )
        assert len(autumn_15m.items) == 20
        assert [item.bucket_start for item in autumn_15m.items] == [
            autumn_start + timedelta(minutes=15 * step) for step in range(20)
        ]

        autumn_1h = await history_service.aggregate_history(
            source,
            payload=AggregateIn(
                node_keys=[f"{sid}:dst_pt"],
                range_start=autumn_start,
                range_end=autumn_start + timedelta(hours=5),
                interval="1h",
                aggregate="avg",
                timezone="America/New_York",
            ),
            default_timezone="America/New_York",
        )
        assert len(autumn_1h.items) == 5
        assert [item.bucket_start for item in autumn_1h.items] == [
            autumn_start + timedelta(hours=step) for step in range(5)
        ]

        dst_grid = BucketGrid(timedelta(hours=1), "America/New_York")
        autumn_grid_cells = await aggregate_cells(
            source,
            columns=[
                PointColumn("avg_v", f"{sid}:dst_pt", "avg", sid, "dst_pt")
            ],
            window=BucketWindow(
                starts=(
                    dst_grid.align(datetime(2026, 11, 1, 5, 15, tzinfo=UTC)),
                ),
                interval=timedelta(hours=1),
                timezone="America/New_York",
            ),
        )
        folded_bucket = datetime(2026, 11, 1, 6, 0, tzinfo=UTC)
        assert autumn_grid_cells[folded_bucket]["avg_v"].samples == 8
        assert autumn_grid_cells[folded_bucket]["avg_v"].value == 8.5

        await _seed_point(
            client,
            sid,
            "rep_pt",
            [
                (datetime(2026, 9, 30, 17, 0, tzinfo=UTC), 80.0, None, "good"),
                (datetime(2026, 10, 15, 2, 0, tzinfo=UTC), 60.0, None, "good"),
                (
                    datetime(2026, 10, 20, 2, 0, tzinfo=UTC),
                    None,
                    '"txt"',
                    "good",
                ),
                (datetime(2026, 11, 10, 2, 0, tzinfo=UTC), 10.0, None, "good"),
            ],
        )
        rep_nk = f"{sid}:rep_pt"
        rep_specs = {
            rep_nk: PointSpec(rep_nk, sid, "rep_pt", "指标", "float", "", True)
        }
        report_data = await fetch_collect_sources(
            [
                ReportCollectSource(
                    code="m_delta",
                    name="月差",
                    mode="archive",
                    bucket="month",
                    agg="delta",
                    points=[
                        ReportCollectPoint(
                            node_key=rep_nk, key="v", name="指标"
                        )
                    ],
                ),
                ReportCollectSource(
                    code="m_cnt",
                    name="月数",
                    mode="archive",
                    bucket="month",
                    agg="count",
                    points=[
                        ReportCollectPoint(
                            node_key=rep_nk, key="v", name="指标"
                        )
                    ],
                ),
            ],
            rep_specs,
            CollectPorts(history=source),
            "2026Q4",
            "quarter",
            "Asia/Shanghai",
        )
        oct_ts = datetime(
            2026, 10, 1, 0, 0, tzinfo=ZoneInfo("Asia/Shanghai")
        ).astimezone(UTC)
        nov_ts = datetime(
            2026, 11, 1, 0, 0, tzinfo=ZoneInfo("Asia/Shanghai")
        ).astimezone(UTC)
        delta_by_ts = {
            row.ts: row.values["v"]
            for row in report_data["collect:m_delta"].rows
        }
        cnt_by_ts = {
            row.ts: row.values["v"] for row in report_data["collect:m_cnt"].rows
        }
        assert delta_by_ts[oct_ts] == Decimal("-20.0")
        assert delta_by_ts[nov_ts] == Decimal("0.0")
        assert cnt_by_ts[oct_ts] == Decimal("3")
        assert cnt_by_ts[nov_ts] == Decimal("1")


async def _assert_latest_and_same_us_paging(
    store: TdengineRecordStore,
    table_id: uuid.UUID,
    rid1: uuid.UUID,
    rid2: uuid.UUID,
) -> None:
    """验证 LAST_ROW 最新行读取与同微秒单页键集正倒序扫描。

    Args: store, table_id, rid1, rid2。
    """
    latest_single = await store.latest(table_id)
    assert latest_single is not None
    assert latest_single.row_id == rid2
    assert [
        row.row_id
        for row in await store.scan_newest(
            window=RecordWindow(table_id=table_id), limit=5
        )
    ] == [rid2, rid1]
    assert [
        row.row_id
        for row in await store.scan_oldest(
            window=RecordWindow(table_id=table_id), limit=5
        )
    ] == [rid1, rid2]
    original_page_size = tdengine_record.SCAN_PAGE_ROWS
    tdengine_record.SCAN_PAGE_ROWS = 1
    try:
        paged_desc = await store.scan_newest(
            window=RecordWindow(table_id=table_id), limit=5
        )
        assert [row.row_id for row in paged_desc] == [rid2, rid1]
        paged_asc = await store.scan_oldest(
            window=RecordWindow(table_id=table_id), limit=5
        )
        assert [row.row_id for row in paged_asc] == [rid1, rid2]
    finally:
        tdengine_record.SCAN_PAGE_ROWS = original_page_size


async def _table_row_count(
    store: TdengineRecordStore, table_id: uuid.UUID
) -> int:
    """通过顺序扫描统计测试台账子表中的记录条数。Args: store, table_id。"""
    return len(
        await store.scan_oldest(
            window=RecordWindow(table_id=table_id), limit=100
        )
    )


async def test_tdengine_dataset_records_full_lifecycle_e2e() -> None:
    """在真实 TDengine 上端到端验证台账记录全生命周期、整列统计与保留期清理。"""
    async with _ephemeral_tdengine_db() as client:
        store = TdengineRecordStore(client=client)
        t_a = uuid.uuid4()
        t_b = uuid.uuid4()
        ts0 = datetime(2026, 8, 24, 0, 0, 0, 123_456, tzinfo=UTC)
        rid1 = uuid.UUID("00000000-0000-7000-8000-000000000001")
        rid2 = uuid.UUID("00000000-0000-7000-8000-000000000002")
        rid3 = uuid.UUID("00000000-0000-7000-8000-000000000003")

        rec1 = DatasetRecord(
            table_id=t_a,
            ts=ts0,
            row_id=rid1,
            values_json={"a": 100.0, "txt": "  \u3000١٢٣  ", "big": 1e250},
            overrides_json={"a": {"v": 200.0}},
            computed_json={"a": None},
            source="manual",
            created_by="u1",
            created_by_name="张三",
        )
        rec2 = DatasetRecord(
            table_id=t_a,
            ts=ts0,
            row_id=rid2,
            values_json={
                "a": 50.0,
                "txt": True,
                "big": 2e250,
                **{f"extra_{index}": index for index in range(300)},
            },
            overrides_json={"a": {"v": None}},
            computed_json=None,
            source="manual",
            created_by="u2",
            created_by_name="李四",
        )
        await store.insert_one(rec1)
        with pytest.raises(DatasetRecordSlotTaken):
            await store.insert_one(rec1)
        await store.insert_one(rec2)

        assert await store.has_rows(t_a) is True
        assert await _table_row_count(store, t_a) == 2

        ms_floor = ts0.replace(microsecond=(ts0.microsecond // 1000) * 1000)
        matched = await store.legacy_matches(
            table_id=t_a, row_id=rid2, millisecond=ms_floor
        )
        assert len(matched) == 1
        assert matched[0].values_json["extra_299"] == 299

        stats = await store.whole_stats(
            table_id=t_a, keys=["a", "txt", "big"], exclude_row_id=None
        )
        assert stats["a"].count == 1
        assert stats["a"].total == Decimal("50.0")
        assert stats["txt"].count == 2
        assert stats["txt"].total == Decimal("124")
        assert stats["big"].average() == pytest.approx(1.5e250)

        await _assert_latest_and_same_us_paging(store, t_a, rid1, rid2)

        await store.delete_one(rec1)
        assert await _table_row_count(store, t_a) == 1
        survivor = await store.get_one(table_id=t_a, row_id=rid2, ts=ts0)
        assert survivor is not None
        assert survivor.created_by_name == "李四"
        assert survivor.values_json["extra_299"] == 299

        ts_col = ts0 + timedelta(hours=1)
        await store.upsert_collected(
            table_id=t_a,
            rows=[
                CollectedRow(
                    ts=ts_col,
                    row_id=rid3,
                    values={"a": 10.0, "manual_col": "初值"},
                    samples={"a": 4},
                )
            ],
            manual_keys=["manual_col"],
        )
        loaded_col = await store.get_one(table_id=t_a, row_id=rid3, ts=ts_col)
        assert loaded_col is not None
        loaded_col.overrides_json = {"a": {"v": 99.0}}
        loaded_col.computed_json = {"c": 198.0}
        await store.save_one(loaded_col)

        await store.upsert_collected(
            table_id=t_a,
            rows=[
                CollectedRow(
                    ts=ts_col,
                    row_id=rid3,
                    values={"a": 20.0, "manual_col": "不可覆盖"},
                    samples={"a": 8, "b": 2},
                )
            ],
            manual_keys=["manual_col"],
        )
        reloaded = await store.get_one(table_id=t_a, row_id=rid3, ts=ts_col)
        assert reloaded is not None
        assert reloaded.values_json == {"a": 20.0, "manual_col": "初值"}
        assert reloaded.overrides_json == {"a": {"v": 99.0}}
        assert reloaded.computed_json == {"c": 198.0}
        assert reloaded.samples_json == {"a": 8, "b": 2}

        rec_b = DatasetRecord(
            table_id=t_b,
            ts=ts0,
            row_id=rid1,
            values_json={"k": None},
            source="import",
        )
        await store.insert_one(rec_b)
        latest_all = await store.latest_by_tables([t_a, t_b, uuid.uuid4()])
        assert set(latest_all) == {t_a, t_b}
        assert latest_all[t_a].row_id == rid3
        assert latest_all[t_b].values_json == {"k": None}

        picked = await store.scan_newest_picked(
            window=RecordWindow(table_id=t_b), keys=["k"], limit=5
        )
        assert picked[0].values == {"k": None}

        overridden = await store.scan_newest(
            window=RecordWindow(
                table_id=t_a, has_overrides=True, sources=("collect",)
            ),
            limit=5,
        )
        assert [item.row_id for item in overridden] == [rid3]

        assert await store.oldest_ts(t_a) == ts0
        removed = await store.delete_window(
            table_id=t_a, from_ts=ts0, to_ts=ts0 + timedelta(minutes=1)
        )
        assert removed == 1
        assert await store.oldest_ts(t_a) == ts_col
        assert await store.chunks_in_span(since=ts0, until=ts_col) == []

        dropped_count = await store.delete_by_table(t_a)
        assert dropped_count == 1
        assert await store.has_rows(t_a) is False
        assert await store.delete_by_table(t_a) == 0
