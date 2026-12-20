"""验证台账保留期清理、任务筛选、隔离范围与索引重建契约。"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from conftest import AppContext

from integration.dataset_helpers import create_table
from lib.utils.ids import uuid7
from platform_server.apps.dataset.crud import (
    CollectedRow,
    RecordWindow,
    record_crud,
    retention_crud,
    table_crud,
)
from platform_server.apps.dataset.services.retention_run import (
    Budget,
    RetentionJob,
    keep_before,
    load_jobs,
    reindex_span,
    sweep_table,
)
from platform_server.apps.dataset.services.sessions import Sessions

pytestmark = pytest.mark.requires_postgres

NOW = datetime(2026, 8, 24, 3, 0, tzinfo=UTC)  # 测试基准当前时刻
KEPT_DAYS = 30  # 测试台账保留天数
EXPIRED_TS = NOW - timedelta(days=KEPT_DAYS + 5)  # 已超过保留期的时刻
FRESH_TS = NOW - timedelta(days=KEPT_DAYS - 5)  # 仍在保留期内的时刻
EPOCH = datetime(2000, 1, 1, tzinfo=UTC)  # 查询窗口下界
FOREVER = datetime(2100, 1, 1, tzinfo=UTC)  # 查询窗口上界
ROW_CEILING = 1000  # 测试查询行数上限


def sessions_of(context: AppContext) -> Sessions:
    """获取测试上下文关联的会话工厂。Args: context。"""
    return context.backfill.sessions


async def seed_rows(
    context: AppContext, table_id: str, moments: list[datetime]
) -> None:
    """向指定台账写入给定时刻的测试记录。Args: context, table_id, moments。"""
    await record_crud.upsert_collected(
        context.session,
        table_id=uuid.UUID(table_id),
        rows=[
            CollectedRow(
                ts=moment, row_id=uuid7(), values={"读数": 1.0}, samples={}
            )
            for moment in moments
        ],
        manual_keys=[],
    )
    await context.session.commit()


async def remaining(context: AppContext, table_id: str) -> list[datetime]:
    """查询指定台账现存记录的升序时间戳列表。Args: context, table_id。"""
    async with sessions_of(context).session() as session:
        rows = await record_crud.scan_oldest(
            session,
            window=RecordWindow(
                table_id=uuid.UUID(table_id),
                since=EPOCH,
                until=FOREVER,
            ),
            limit=ROW_CEILING,
        )
    return sorted(row.ts for row in rows)


async def make_ledger(
    context: AppContext, *, code: str, retention_days: int | None
) -> dict[str, Any]:
    """创建带指定保留期配置的测试台账。Args: context, code, retention_days。"""
    return await create_table(
        context.client,
        code=f"{code}_{uuid7().hex[:8]}",
        retention_days=retention_days,
    )


async def test_only_the_rows_past_the_retention_are_deleted(
    app_context: AppContext,
) -> None:
    """验证保留期清理仅删除超期记录并保留有效记录。Args: app_context。"""
    table = await make_ledger(
        app_context, code="ret_basic", retention_days=KEPT_DAYS
    )
    await seed_rows(app_context, table["id"], [EXPIRED_TS, FRESH_TS])
    result = await sweep_table(
        sessions_of(app_context),
        RetentionJob(
            table_id=uuid.UUID(table["id"]),
            code=str(table["code"]),
            retention_days=KEPT_DAYS,
        ),
        now=NOW,
        budget=Budget(1_000),
    )
    assert result.rows == 1
    assert await remaining(app_context, table["id"]) == [FRESH_TS]


async def test_a_ledger_kept_forever_never_loses_a_row(
    app_context: AppContext,
) -> None:
    """验证未设置保留期的永久台账不会删除任何记录。Args: app_context。"""
    table = await make_ledger(
        app_context, code="ret_forever", retention_days=None
    )
    await seed_rows(app_context, table["id"], [EXPIRED_TS, FRESH_TS])
    job = RetentionJob(
        table_id=uuid.UUID(table["id"]),
        code=str(table["code"]),
        retention_days=None,
    )
    assert keep_before(job, NOW) is None
    result = await sweep_table(
        sessions_of(app_context), job, now=NOW, budget=Budget(1_000)
    )
    assert result.rows == 0
    assert await remaining(app_context, table["id"]) == [
        EXPIRED_TS,
        FRESH_TS,
    ]


async def test_the_job_list_skips_the_ledgers_kept_forever(
    app_context: AppContext,
) -> None:
    """验证清理任务列表自动跳过永久保留的台账。Args: app_context。"""
    kept = await make_ledger(
        app_context, code="ret_listed", retention_days=KEPT_DAYS
    )
    forever = await make_ledger(
        app_context, code="ret_unlisted", retention_days=None
    )
    await app_context.session.commit()
    jobs = await load_jobs(sessions_of(app_context))
    codes = {job.code for job in jobs}
    assert kept["code"] in codes
    assert forever["code"] not in codes
    assert all(
        job.retention_days is not None and job.retention_days > 0
        for job in jobs
    )


async def test_one_ledger_does_not_see_another_ledgers_rows(
    app_context: AppContext,
) -> None:
    """验证清理单张台账时不会影响其他台账的记录。Args: app_context。"""
    mine = await make_ledger(
        app_context, code="ret_mine", retention_days=KEPT_DAYS
    )
    neighbour = await make_ledger(
        app_context, code="ret_neighbour", retention_days=KEPT_DAYS
    )
    await seed_rows(app_context, mine["id"], [EXPIRED_TS])
    await seed_rows(app_context, neighbour["id"], [EXPIRED_TS])
    await sweep_table(
        sessions_of(app_context),
        RetentionJob(
            table_id=uuid.UUID(mine["id"]),
            code=str(mine["code"]),
            retention_days=KEPT_DAYS,
        ),
        now=NOW,
        budget=Budget(1_000),
    )
    assert await remaining(app_context, mine["id"]) == []
    assert await remaining(app_context, neighbour["id"]) == [EXPIRED_TS]


async def test_the_oldest_row_lookup_answers_from_the_hypertable(
    app_context: AppContext,
) -> None:
    """验证空表与有数场景下查询最早记录时刻。Args: app_context。"""
    table = await make_ledger(
        app_context, code="ret_floor", retention_days=KEPT_DAYS
    )
    async with sessions_of(app_context).session() as session:
        assert (
            await retention_crud.oldest_ts(session, uuid.UUID(table["id"]))
            is None
        )
    await seed_rows(app_context, table["id"], [FRESH_TS, EXPIRED_TS])
    async with sessions_of(app_context).session() as session:
        found = await retention_crud.oldest_ts(session, uuid.UUID(table["id"]))
    assert found == EXPIRED_TS


async def test_the_chunk_listing_resolves_and_the_reindex_really_runs(
    app_context: AppContext,
) -> None:
    """验证分块查询与时间区间索引重建可正常执行。Args: app_context。"""
    table = await make_ledger(
        app_context, code="ret_chunks", retention_days=KEPT_DAYS
    )
    await seed_rows(app_context, table["id"], [EXPIRED_TS, FRESH_TS])
    async with sessions_of(app_context).session() as session:
        names = await retention_crud.chunks_in_span(
            session,
            since=EXPIRED_TS - timedelta(days=1),
            until=NOW,
        )
        steady_names = await retention_crud.chunks_in_span(
            session,
            since=EXPIRED_TS,
            until=EXPIRED_TS + timedelta(days=1),
        )
    assert names
    assert steady_names
    assert all(retention_crud.CHUNK_NAME.match(name) for name in names)
    done = await reindex_span(
        sessions_of(app_context),
        span=(EXPIRED_TS - timedelta(days=1), NOW),
    )
    assert done >= 1


async def test_the_retention_column_is_readable_back_from_the_table(
    app_context: AppContext,
) -> None:
    """验证台账保留天数配置可被完整读取回传。Args: app_context。"""
    table = await make_ledger(app_context, code="ret_column", retention_days=7)
    await app_context.session.commit()
    async with sessions_of(app_context).session() as session:
        row = await table_crud.get(session, uuid.UUID(table["id"]))
    assert row is not None
    assert row.retention_days == 7
