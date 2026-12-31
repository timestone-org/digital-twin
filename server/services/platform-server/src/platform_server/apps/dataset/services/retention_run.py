"""提供台账过期数据分批清理与索引回收执行能力。"""

import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from platform_server.apps.dataset.crud import retention_crud, table_crud
from platform_server.apps.dataset.crud.session_route import record_session_of
from platform_server.apps.dataset.services.sessions import (
    Sessions,
    relational_sessions_of,
    timeseries_sessions_of,
)

_logger = get_logger("platform.dataset.retention")

BATCH_WINDOW = timedelta(days=7)  # 单批清理时间窗口宽度
MAX_WINDOWS_PER_TABLE = 4096  # 单表最大清理批次数上限
MAX_REINDEX_CHUNKS = 32  # 单次最大索引回收分块数
DELETE_STATEMENT_TIMEOUT_MS = 30_000  # 批删语句超时时长（毫秒）
REINDEX_STATEMENT_TIMEOUT_MS = 60_000  # 索引回收语句超时时长（毫秒）


@dataclass(frozen=True)
class RetentionJob:
    """待执行保留期清理的台账配置。"""

    table_id: uuid.UUID
    code: str
    retention_days: int | None


@dataclass(frozen=True)
class SweepResult:
    """单张台账清理后的删除行数与覆盖时间跨度。"""

    rows: int
    span: tuple[datetime, datetime] | None


NOTHING = SweepResult(rows=0, span=None)  # 空清理结果常量


@dataclass
class RetentionStats:
    """单次清理周期的汇总统计信息。"""

    tables: int = 0
    rows: int = 0
    failed: int = 0
    is_capped: bool = False
    reindexed: int = 0
    swept: list[str] = field(default_factory=list[str])
    span_from: datetime | None = None
    span_to: datetime | None = None

    def absorb(self, job: RetentionJob, result: SweepResult) -> None:
        """合并单张台账的清理结果至汇总统计。

        Args: job, result。
        """
        self.rows += result.rows
        if result.rows:
            self.swept.append(job.code)
        if result.span is None:
            return
        since, until = result.span
        self.span_from = _earlier(self.span_from, since)
        self.span_to = _later(self.span_to, until)

    def span(self) -> tuple[datetime, datetime] | None:
        """获取本周期删除操作覆盖的时间跨度。"""
        if self.span_from is None or self.span_to is None:
            return None
        return self.span_from, self.span_to


class Budget:
    """单次清理周期的删除行数预算控制器。"""

    def __init__(self, max_rows: int) -> None:
        """初始化删除行数预算。

        Args: max_rows。
        """
        self._max_rows = max(1, max_rows)
        self._used = 0

    @property
    def max_rows(self) -> int:
        """返回本周期允许的最大删除行数上限。"""
        return self._max_rows

    @property
    def used(self) -> int:
        """返回当前已消耗的删除行数。"""
        return self._used

    @property
    def is_exhausted(self) -> bool:
        """判断删除行数预算是否已耗尽。"""
        return self._used >= self._max_rows

    def add(self, rows: int) -> None:
        """累加本批实际删除的行数。

        Args: rows。
        """
        self._used += max(0, rows)


async def load_jobs(sessions: Sessions) -> list[RetentionJob]:
    """查询所有配置了数据保留期的台账清理任务。

    Args: sessions。
    """
    async with relational_sessions_of(sessions).session() as session:
        rows = await table_crud.with_retention(session)
    return [
        RetentionJob(table_id=table_id, code=code, retention_days=days)
        for table_id, code, days in rows
    ]


def keep_before(job: RetentionJob, now: datetime) -> datetime | None:
    """计算台账的数据保留截止时间，永久保留时返回空。

    Args: job, now。
    """
    if job.retention_days is None or job.retention_days <= 0:
        return None
    try:
        return now - timedelta(days=job.retention_days)
    except OverflowError:
        return None


async def sweep_table(
    sessions: Sessions, job: RetentionJob, *, now: datetime, budget: Budget
) -> SweepResult:
    """清理单张台账中早于保留截止时间的过期记录。

    Args: sessions, job, now, budget。
    """
    cutoff = keep_before(job, now)
    if cutoff is None:
        return NOTHING
    async with timeseries_sessions_of(sessions).session() as session:
        floor = await retention_crud.oldest_ts(session, job.table_id)
        if floor is None or floor >= cutoff:
            return NOTHING
        result = await _delete_windows(session, job, floor, cutoff, budget)
    if result.rows:
        _logger.info(
            "dataset_retention_table_swept",
            "这张台账的过期行已删掉",
            table_code=job.code,
            retention_days=job.retention_days,
            rows=result.rows,
            cutoff=cutoff.isoformat(),
        )
    return result


async def reindex_span(
    sessions: Sessions, *, span: tuple[datetime, datetime]
) -> int:
    """回收指定时间跨度内的索引空间并返回成功数量。

    Args: sessions, span。
    """
    since, until = span
    try:
        async with timeseries_sessions_of(sessions).session() as session:
            names = await retention_crud.chunks_in_span(
                session, since=since, until=until
            )
            return await _reindex_each(session, names)
    except Exception as error:
        _logger.warning(
            "dataset_retention_reindex_failed",
            "回收索引这一步出错，本趟清理的结果不受影响",
            error_type=type(error).__name__,
        )
        return 0


async def _delete_windows(
    session: AsyncSession,
    job: RetentionJob,
    floor: datetime,
    cutoff: datetime,
    budget: Budget,
) -> SweepResult:
    """按时间窗口分批删除指定范围内的过期记录。

    Args: session, job, floor, cutoff, budget。
    """
    total = 0
    windows = 0
    start = floor
    touched = floor
    record_session = record_session_of(session)
    while start < cutoff and windows < MAX_WINDOWS_PER_TABLE:
        stop = min(start + BATCH_WINDOW, cutoff)
        await _apply_statement_timeout(
            record_session, DELETE_STATEMENT_TIMEOUT_MS
        )
        rows = await retention_crud.delete_window(
            record_session, table_id=job.table_id, from_ts=start, to_ts=stop
        )
        await record_session.commit()
        total += rows
        budget.add(rows)
        windows += 1
        touched = stop
        start = stop
        await asyncio.sleep(0)
        if budget.is_exhausted:
            break
    return SweepResult(rows=total, span=(floor, touched) if total else None)


async def _reindex_each(session: AsyncSession, names: list[str]) -> int:
    """逐个执行分块索引回收并统计成功数量。

    Args: session, names。
    """
    done = 0
    for name in names[:MAX_REINDEX_CHUNKS]:
        if not retention_crud.CHUNK_NAME.match(name):
            _logger.warning(
                "dataset_retention_chunk_rejected",
                "chunk 名的形状不对，跳过它的 REINDEX",
                chunk=name,
            )
            continue
        if await _reindex_one(session, name):
            done += 1
        await asyncio.sleep(0)
    return done


async def _reindex_one(session: AsyncSession, name: str) -> bool:
    """对单个分块执行索引回收，失败时跳过并返回假。

    Args: session, name。
    """
    record_session = record_session_of(session)
    try:
        await _apply_statement_timeout(
            record_session, REINDEX_STATEMENT_TIMEOUT_MS
        )
        await retention_crud.reindex_chunk(record_session, name)
        await record_session.commit()
    except Exception as error:
        await record_session.rollback()
        _logger.warning(
            "dataset_retention_reindex_skipped",
            "这个 chunk 没拿到排他锁，跳过它的 REINDEX",
            chunk=name,
            error_type=type(error).__name__,
        )
        return False
    return True


def _dialect_name(session: object) -> str | None:
    """获取会话关联的数据库方言名称。

    Args: session。
    """
    get_bind = getattr(session, "get_bind", None)
    bind = get_bind() if callable(get_bind) else getattr(session, "bind", None)
    dialect = getattr(bind, "dialect", None)
    name = getattr(dialect, "name", None)
    return name if isinstance(name, str) else None


async def _apply_statement_timeout(
    session: AsyncSession, timeout_ms: int
) -> None:
    """为当前事务设置维护操作语句超时。

    Args: session, timeout_ms。
    """
    if _dialect_name(session) != "postgresql":
        return
    bounded_ms = max(1, int(timeout_ms))
    await session.execute(
        text(f"SET LOCAL statement_timeout = '{bounded_ms}ms'")
    )


def _earlier(current: datetime | None, given: datetime) -> datetime:
    """返回两个时间中较早者。

    Args: current, given。
    """
    return given if current is None else min(current, given)


def _later(current: datetime | None, given: datetime) -> datetime:
    """返回两个时间中较晚者。

    Args: current, given。
    """
    return given if current is None else max(current, given)
