"""提供报告模块对台账数据的只读查询适配能力。"""

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.services import (
    ColumnSpec,
    EffectiveRow,
    EffectiveWindow,
    column_service,
    record_read,
    table_service,
)

MAX_ROWS = 20_000  # 单次取数最大行数
_EPSILON = timedelta(microseconds=1)  # 时间区间上界微秒偏移


@dataclass(frozen=True)
class SourceWindow:
    """有界时间窗取数请求。"""

    table: str
    since: datetime | None
    until: datetime
    limit: int = MAX_ROWS
    is_stale: bool = False


@dataclass(frozen=True)
class SourceData:
    """台账取数结果及列元数据。"""

    rows: tuple[EffectiveRow, ...]
    columns: tuple[ColumnSpec, ...]
    is_truncated: bool
    is_stale: bool = False


async def read_window(
    session: AsyncSession, wanted: SourceWindow
) -> SourceData:
    """按指定时间窗读取台账生效数据。Args: session, wanted。"""
    table_id = await table_service.resolve_table_code(session, wanted.table)
    columns = await column_service.list_column_specs(session, table_id=table_id)
    scan = await record_read.scan_effective(
        session,
        window=EffectiveWindow(
            table_id=table_id, since=wanted.since, until=wanted.until - _EPSILON
        ),
        limit=wanted.limit,
    )
    return SourceData(
        rows=scan.rows,
        columns=columns,
        is_truncated=scan.is_truncated,
        is_stale=wanted.is_stale,
    )


async def latest_stamp(
    session: AsyncSession, table: str, until: datetime
) -> datetime | None:
    """获取指定截止时刻之前的最新数据时间戳。Args: session, table, until。"""
    found = await read_window(
        session, SourceWindow(table=table, since=None, until=until, limit=1)
    )
    return found.rows[-1].ts if found.rows else None
