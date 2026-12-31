"""验证台账记录窗口扫描截断口径、时间过滤解析与游标锚点契约。"""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest

from lib.errors.base import ValidationFailed
from lib.testing import InMemoryCache, UnavailableCache
from platform_server.apps.dataset.crud import RecordWindow
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.services import record_read
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.latest_cache import (
    CachedLatest,
    DatasetLatestCache,
    latest_cache_key,
)

TABLE_ID = uuid.uuid4()  # 示例台账标识


class StubCrud:
    """按固定行数应答的取数替身。"""

    def __init__(self, total: int) -> None:
        """初始化模拟总行数。Args: total。"""
        self.total = total
        self.asked = 0

    async def scan_newest(
        self, session: Any, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按上限加一的口径返回模拟记录列表。Args: session, window, limit。"""
        assert session is None
        self.asked = limit
        count = min(self.total, limit + 1)
        return [
            DatasetRecord(
                table_id=window.table_id,
                ts=datetime(2026, 8, 23, hour, tzinfo=UTC),
                row_id=uuid.uuid4(),
                values_json={},
                source="manual",
            )
            for hour in range(count)
        ]


@pytest.fixture
def window() -> RecordWindow:
    """构造仅限定台账标识的扫描窗口。"""
    return RecordWindow(table_id=TABLE_ID)


async def test_exactly_the_limit_is_complete_not_truncated(
    window: RecordWindow, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证结果数恰好等于上限时标记为未截断。Args: window, monkeypatch。"""
    stub = StubCrud(total=3)
    monkeypatch.setattr(record_read, "record_crud", stub)

    scan = await record_read.scan_window(None, window=window, limit=3)

    assert len(scan.rows) == 3
    assert scan.is_truncated is False


async def test_one_row_past_the_limit_is_a_truncation(
    window: RecordWindow, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证结果数超出上限一行时标记为截断。Args: window, monkeypatch。"""
    stub = StubCrud(total=4)
    monkeypatch.setattr(record_read, "record_crud", stub)

    scan = await record_read.scan_window(None, window=window, limit=3)

    assert len(scan.rows) == 3
    assert scan.is_truncated is True


async def test_the_rows_that_survive_a_truncation_are_the_newest(
    window: RecordWindow, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证截断后保留最新的一批记录。Args: window, monkeypatch。"""
    stub = StubCrud(total=10)
    monkeypatch.setattr(record_read, "record_crud", stub)

    scan = await record_read.scan_window(None, window=window, limit=2)

    assert [row.ts.hour for row in scan.rows] == [0, 1]


def test_a_malformed_moment_is_rejected_instead_of_ignored() -> None:
    """验证非法时间过滤参数被拒绝。"""
    with pytest.raises(ValidationFailed):
        record_read.parse_filters(since="昨天", until=None)


def test_a_missing_moment_means_no_bound() -> None:
    """验证未提供时间范围时表示不限边界。"""
    assert record_read.parse_filters(since=None, until=None) == (
        record_read.RecordFilters()
    )


def test_a_naive_moment_is_read_as_utc() -> None:
    """验证无时区时间过滤字符串按 UTC 解析。"""
    filters = record_read.parse_filters(since="2026-08-23T10:00:00", until=None)

    assert filters.since == datetime(2026, 8, 23, 10, tzinfo=UTC)


def test_a_page_anchor_keeps_the_microseconds_of_the_last_row() -> None:
    """验证分页游标完整保留末行时间微秒精度。"""
    last = DatasetRecord(
        table_id=TABLE_ID,
        ts=datetime(2026, 8, 23, 1, 2, 3, 123456, tzinfo=UTC),
        row_id=uuid.uuid4(),
        values_json={},
        source="manual",
    )
    scan = record_read.WindowScan(rows=[last], is_truncated=True, limit=1)
    assert record_read._anchor_of(record_read._next_cursor(scan)) == (
        last.ts,
        last.row_id,
    )


def test_the_empty_keys_hint_names_the_repeated_parameter() -> None:
    """验证空白列键列表错误提示包含参数名说明。"""
    with pytest.raises(ValidationFailed) as caught:
        record_read._require_keys([" "])
    assert caught.value.details[0].message == "用重复的 keys 参数点名要取的列"


async def test_latest_cache_roundtrips_handles_corrupt_and_fails_open() -> None:
    """验证台账最新值缓存支持读写失效、损坏载荷丢弃与 Redis 异常降级。"""
    store = InMemoryCache()
    cache = DatasetLatestCache(store=store, ttl_s=30)
    ts = datetime(2026, 10, 23, 3, 0, tzinfo=UTC)
    snapshot = CachedLatest(
        table_id=TABLE_ID,
        ts=ts,
        raw_values={"kwh": 12},
        computed={"heat": 5.5},
        collect_mode="aggregate",
        collect_interval_ms=300_000,
        is_enabled=True,
        column_keys=frozenset({"kwh", "heat"}),
    )

    await cache.set("energy", snapshot)
    assert await cache.get("energy") == snapshot

    await cache.invalidate("energy")
    assert await cache.get("energy") is None

    await store.set_json(latest_cache_key("bad_type"), ["not-a-dict"], ttl_s=30)
    assert await cache.get("bad_type") is None
    await store.set_json(
        latest_cache_key("bad_fields"),
        {"collect_mode": "manual", "collect_interval_ms": True},
        ttl_s=30,
    )
    assert await cache.get("bad_fields") is None
    await store.set_json(
        latest_cache_key("bad_uuid"),
        {
            "table_id": "not-a-uuid",
            "ts": None,
            "raw_values": {},
            "computed": {},
            "collect_mode": "manual",
            "collect_interval_ms": 0,
            "is_enabled": True,
            "column_keys": [],
        },
        ttl_s=30,
    )
    assert await cache.get("bad_uuid") is None
    await store.set_json(
        latest_cache_key("bad_ts"),
        {
            "table_id": None,
            "ts": "not-a-time",
            "raw_values": {},
            "computed": {},
            "collect_mode": "manual",
            "collect_interval_ms": 0,
            "is_enabled": True,
            "column_keys": [],
        },
        ttl_s=30,
    )
    assert await cache.get("bad_ts") is None

    down = DatasetLatestCache(store=UnavailableCache(), ttl_s=30)
    assert await down.get("energy") is None
    await down.set("energy", snapshot)
    await down.invalidate("energy")


async def test_batch_latest_uses_cache_and_batches_misses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批量与单表最新值读取优先命中缓存并对未命中编码批量查库回填。

    Args: monkeypatch。
    """
    store = InMemoryCache()
    cache = DatasetLatestCache(store=store, ttl_s=30)
    ts = datetime(2026, 10, 23, 4, 0, tzinfo=UTC)
    cached_id = uuid.uuid4()
    await cache.set(
        "cached_tbl",
        CachedLatest(
            table_id=cached_id,
            ts=ts,
            raw_values={"v": 1},
            computed={},
            collect_mode="manual",
            collect_interval_ms=0,
            is_enabled=True,
            column_keys=frozenset({"v"}),
        ),
    )

    db_table = DatasetTable(
        id=TABLE_ID,
        code="db_tbl",
        name="数据库表",
        collect_mode="aggregate",
        collect_interval_ms=300_000,
        is_enabled=True,
    )
    db_col = DatasetColumn(
        id=uuid.uuid4(),
        table_id=TABLE_ID,
        key="kwh",
        name="电量",
        data_type="number",
        source="manual",
        order_index=0,
    )
    db_rec = DatasetRecord(
        table_id=TABLE_ID,
        ts=ts,
        row_id=uuid.uuid4(),
        values_json={"kwh": 42},
        computed_json={"ratio": 2},
        source="collect",
    )

    class _TableCrudStub:
        """模拟按编码查询台账的最小桩。"""

        async def get_by_code(
            self, _session: Any, code: str
        ) -> DatasetTable | None:
            """按单编码返回测试台账。Args: _session, code。"""
            return db_table if code == "db_tbl" else None

        async def get_by_codes(
            self, _session: Any, codes: list[str]
        ) -> list[DatasetTable]:
            """按编码列表返回命中的测试台账。Args: _session, codes。"""
            return [db_table] if "db_tbl" in codes else []

    class _ColumnCrudStub:
        """模拟按表查询列的最小桩。"""

        async def list_by_table(
            self, _session: Any, table_id: uuid.UUID
        ) -> list[DatasetColumn]:
            """返回单表列清单。Args: _session, table_id。"""
            return [db_col] if table_id == TABLE_ID else []

        async def list_by_tables(
            self, _session: Any, table_ids: set[uuid.UUID]
        ) -> list[DatasetColumn]:
            """返回多表列清单。Args: _session, table_ids。"""
            return [db_col] if TABLE_ID in table_ids else []

    class _RecordCrudStub:
        """模拟按表读取最新记录的最小桩。"""

        async def latest(
            self, _session: Any, table_id: uuid.UUID
        ) -> DatasetRecord | None:
            """返回单表最新记录。Args: _session, table_id。"""
            return db_rec if table_id == TABLE_ID else None

        async def latest_by_tables(
            self, _session: Any, table_ids: list[uuid.UUID]
        ) -> dict[uuid.UUID, DatasetRecord]:
            """返回多表最新记录映射。Args: _session, table_ids。"""
            return {TABLE_ID: db_rec} if TABLE_ID in table_ids else {}

    monkeypatch.setattr(record_read, "table_crud", _TableCrudStub())
    monkeypatch.setattr(record_read, "column_crud", _ColumnCrudStub())
    monkeypatch.setattr(record_read, "record_crud", _RecordCrudStub())

    assert await record_read.read_latest_by_codes(None, codes=[]) == {}  # type: ignore[arg-type]  # 桩替换数据库调用
    out = await record_read.read_batch_latest_by_codes(
        None,  # type: ignore[arg-type]  # 桩替换数据库调用
        codes=["cached_tbl", "db_tbl", "missing_tbl", "db_tbl"],
        cache=cache,
    )
    assert [(item.code, item.is_missing) for item in out.items] == [
        ("cached_tbl", False),
        ("db_tbl", False),
        ("missing_tbl", True),
    ]
    assert out.items[1].values == {"kwh": 42}
    assert out.items[1].computed == {"ratio": 2}
    assert await cache.get("db_tbl") is not None

    single = await record_read.read_latest_by_code(
        None,  # type: ignore[arg-type]  # 桩替换数据库调用
        code="db_tbl",
        cache=cache,
    )
    assert single is not None
    assert single.values["kwh"] == 42

    await cache.invalidate("db_tbl")
    reloaded = await record_read.read_latest_by_code(
        None,  # type: ignore[arg-type]  # 桩替换数据库调用
        code="db_tbl",
        cache=cache,
    )
    assert reloaded is not None
    assert await cache.get("db_tbl") is not None
    assert (
        await record_read.read_latest_by_code(
            None,  # type: ignore[arg-type]  # 桩替换数据库调用
            code="missing_tbl",
            cache=cache,
        )
        is None
    )


async def test_dirty_log_still_marks_when_invalidator_raises() -> None:
    """验证缓存失效器异常不阻断脏表集合写入。"""

    class _BrokenInvalidator:
        """总是抛出异常的缓存失效器替身。"""

        async def invalidate(self, _table_code: str) -> None:
            """抛出模拟异常。Args: _table_code。"""
            raise RuntimeError("cache error")

    sink = InMemoryCache()
    dirty = DatasetDirtyLog(sink=sink, invalidator=_BrokenInvalidator())
    await dirty.mark("energy")
    assert await sink.pop_set("platform:dataset:dirty") == ["energy"]
