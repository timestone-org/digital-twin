"""提供聚合采集器集成用例共用的固定时间轴与执行辅助函数。"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from conftest import AppContext

from integration.dataset_helpers import ArchiveWriter, create_table
from lib.db import run_after_commit_hooks
from platform_server.apps.collect.services import ReadOnlyHistorySource
from platform_server.apps.dataset.crud import table_crud
from platform_server.apps.dataset.services.collect_run import (
    RunContext,
    RunLimits,
    RunOutcome,
    collect_table,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog

SHANGHAI = "Asia/Shanghai"  # 测试默认时区
HOUR = timedelta(hours=1)  # 小时时间跨度
HOUR_MS = 3_600_000  # 小时毫秒数
NOW = datetime(2026, 8, 24, 5, 30, tzinfo=UTC)  # 固定测试当前时刻
CLOSED = datetime(2026, 8, 24, 4, 0, tzinfo=UTC)  # 最近已关闭小时桶
POINT = "meter_kwh"  # 默认测试点位编码


async def aggregate_table(
    client: httpx.AsyncClient, **overrides: Any
) -> dict[str, Any]:
    """创建按小时聚合的测试台账。Args: client, overrides。"""
    return await create_table(
        client,
        collect_mode="aggregate",
        collect_interval_ms=HOUR_MS,
        **overrides,
    )


async def run_pass(
    context: AppContext,
    runner: tuple[DatasetDirtyLog, ArchiveWriter],
    *,
    table_id: str,
    now: datetime = NOW,
    tail: int = 0,
) -> RunOutcome | None:
    """执行一轮聚合采集并提交结果及提交后钩子。

    Args: context, runner, table_id, now, tail。
    """
    dirty_log, writer = runner
    outcome = await collect_table(
        context.sessions,
        RunContext(
            history=ReadOnlyHistorySource(database=writer.database),
            dirty=dirty_log,
            timezone=SHANGHAI,
        ),
        table_id=uuid.UUID(table_id),
        now=now,
        limits=RunLimits(recompute_tail_buckets=tail, max_buckets_per_tick=240),
    )
    await context.session.commit()
    await run_after_commit_hooks(context.session)
    return outcome


async def rows_of(
    client: httpx.AsyncClient, table_id: str
) -> list[dict[str, Any]]:
    """查询台账当前全部数据行并按时间升序返回。Args: client, table_id。"""
    response = await client.get(
        f"/api/v1/platform/dataset-tables/{table_id}/records",
        params={"size": 50},
    )
    assert response.status_code == 200, response.text
    items: list[dict[str, Any]] = response.json()["data"]["items"]
    return sorted(items, key=lambda row: str(row["ts"]))


async def watermark_of(context: AppContext, table_id: str) -> datetime | None:
    """查询指定台账当前的采集水位时刻。Args: context, table_id。"""
    table = await table_crud.get(context.session, uuid.UUID(table_id))
    assert table is not None
    await context.session.refresh(table)
    return table.last_collected_ts


async def set_watermark(
    context: AppContext, table_id: str, moment: datetime
) -> None:
    """将指定台账的采集水位设置为目标时刻。Args: context, table_id, moment。"""
    table = await table_crud.get(context.session, uuid.UUID(table_id))
    assert table is not None
    table.last_collected_ts = moment
    await context.session.commit()
