"""验证台账记录窗口扫描截断口径、时间过滤解析与游标锚点契约。"""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest

from lib.errors.base import ValidationFailed
from platform_server.apps.dataset.crud import RecordWindow
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.dataset.services import record_read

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
