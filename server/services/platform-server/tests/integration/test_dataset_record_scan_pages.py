"""验证台账记录分页扫描无漏无重、尊重调用锚点并仅保留指定键。"""

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from conftest import AppContext
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession

from integration.dataset_helpers import create_table
from lib.utils.ids import uuid7
from platform_server.apps.dataset.crud import (
    CollectedRow,
    RecordWindow,
    record_crud,
)
from platform_server.apps.dataset.crud import record as record_module
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.dataset.services.effective import merge_effective

pytestmark = pytest.mark.requires_postgres

START = datetime(2026, 11, 9, 0, 0, tzinfo=UTC)  # 测试时间序列起点
PAGE_ROWS = 2  # 每页扫描行数上限
# 连续测试时刻列表
MOMENTS = [START + timedelta(minutes=minute) for minute in range(7)]
SHARED_TS = MOMENTS[3]  # 同刻重复行时刻
EPOCH = datetime(2000, 1, 1, tzinfo=UTC)  # 查询窗口下界
FOREVER = datetime(2100, 1, 1, tzinfo=UTC)  # 查询窗口上界


@contextmanager
def counted_scans(session: AsyncSession) -> Iterator[list[str]]:
    """统计指定会话发出的台账记录查询语句。Args: session。"""
    issued: list[str] = []
    engine = session.sync_session.get_bind()

    def on_execute(*args: Any) -> None:
        """收集针对台账记录表的查询语句。Args: args。"""
        statement = str(args[2])
        if statement.lstrip().startswith("SELECT") and (
            "dataset_records" in statement
        ):
            issued.append(statement)

    event.listen(engine, "before_cursor_execute", on_execute)
    try:
        yield issued
    finally:
        event.remove(engine, "before_cursor_execute", on_execute)


async def seed(
    context: AppContext,
) -> tuple[uuid.UUID, list[tuple[datetime, uuid.UUID]]]:
    """种八行（其中两行同 ts），回台账 id 与全部行键（正序）。

    Args: context。
    """
    table = await create_table(context.client, code=f"scan_{uuid7().hex[:8]}")
    table_id = uuid.UUID(table["id"])
    rows = [
        CollectedRow(
            ts=moment, row_id=uuid7(), values={"读数": 1.0}, samples={}
        )
        for moment in [*MOMENTS, SHARED_TS]
    ]
    await record_crud.upsert_collected(
        context.session, table_id=table_id, rows=rows, manual_keys=[]
    )
    await context.session.commit()
    keys = sorted((row.ts, row.row_id) for row in rows)
    return table_id, keys


@pytest.fixture
def small_pages(monkeypatch: pytest.MonkeyPatch) -> None:
    """将单页扫描行数调小以覆盖多页翻页路径。Args: monkeypatch。"""
    monkeypatch.setattr(
        record_module, "SCAN_PAGE_ROWS", PAGE_ROWS, raising=False
    )


@pytest.mark.usefixtures("small_pages")
async def test_the_oldest_first_scan_pages_without_gaps_or_repeats(
    app_context: AppContext,
) -> None:
    """验证正序分页扫描完整返回所有记录且无缺失重复。Args: app_context。"""
    table_id, keys = await seed(app_context)
    window = RecordWindow(table_id=table_id, since=EPOCH, until=FOREVER)

    async with app_context.sessions.session() as session:
        with counted_scans(session) as issued:
            rows = await record_crud.scan_oldest(
                session, window=window, limit=len(keys)
            )

    assert [(row.ts, row.row_id) for row in rows] == keys
    assert len(issued) >= len(keys) // PAGE_ROWS + 1


@pytest.mark.usefixtures("small_pages")
async def test_the_newest_first_scan_keeps_the_newest_batch_when_truncated(
    app_context: AppContext,
) -> None:
    """验证倒序分页扫描截断时保留最新一批记录。Args: app_context。"""
    table_id, keys = await seed(app_context)
    window = RecordWindow(table_id=table_id, since=EPOCH, until=FOREVER)
    limit = 4

    async with app_context.sessions.session() as session:
        with counted_scans(session) as issued:
            rows = await record_crud.scan_newest(
                session, window=window, limit=limit
            )

    assert [(row.ts, row.row_id) for row in rows] == keys[::-1][: limit + 1]
    assert len(issued) == len(rows) // PAGE_ROWS + 1


@pytest.mark.usefixtures("small_pages")
async def test_paging_respects_the_callers_own_anchor(
    app_context: AppContext,
) -> None:
    """验证内部分页不会覆盖调用方传入的游标锚点。Args: app_context。"""
    table_id, keys = await seed(app_context)
    anchor = keys[5]
    window = RecordWindow(
        table_id=table_id, since=EPOCH, until=FOREVER, after_key=anchor
    )

    async with app_context.sessions.session() as session:
        rows = await record_crud.scan_newest(
            session, window=window, limit=len(keys)
        )

    assert [(row.ts, row.row_id) for row in rows] == keys[:5][::-1]


async def test_the_picked_scan_keeps_only_the_named_keys_with_presence(
    app_context: AppContext,
) -> None:
    """验证按列裁剪扫描仅保留指定键并保留空值存在性。Args: app_context。"""
    table = await create_table(
        app_context.client, code=f"pick_{uuid7().hex[:8]}"
    )
    table_id = uuid.UUID(table["id"])
    app_context.session.add_all(
        [
            DatasetRecord(
                table_id=table_id,
                ts=MOMENTS[0],
                row_id=uuid7(),
                values_json={"读数": 1.0, "旧值": 9.0, "无关": "x" * 64},
                overrides_json={"读数": {"v": 5.0, "by": "u"}},
                computed_json={"旧值": None, "无关算": 1},
                source="manual",
            ),
            DatasetRecord(
                table_id=table_id,
                ts=MOMENTS[1],
                row_id=uuid7(),
                values_json={"无关": 1},
                overrides_json=None,
                computed_json=None,
                source="manual",
            ),
        ]
    )
    await app_context.session.commit()
    window = RecordWindow(table_id=table_id, since=EPOCH, until=FOREVER)

    async with app_context.sessions.session() as session:
        rows = await record_crud.scan_newest_picked(
            session, window=window, keys=["读数", "旧值"], limit=10
        )

    assert [row.ts for row in rows] == [MOMENTS[1], MOMENTS[0]]
    empty, full = rows
    assert (empty.values, empty.overrides, empty.computed) == (None, None, None)
    assert full.values == {"读数": 1.0, "旧值": 9.0}
    assert full.overrides == {"读数": {"v": 5.0, "by": "u"}}
    assert full.computed == {"旧值": None}
    merged = merge_effective(full.values, full.overrides, full.computed)
    assert merged == {"读数": 5.0, "旧值": None}
