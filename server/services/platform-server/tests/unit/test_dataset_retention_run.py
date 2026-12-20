"""验证保留期清理的分批删除、预算控制、空值保护与索引回收契约。"""

import contextlib
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.services import retention_run
from platform_server.apps.dataset.services.retention_run import (
    BATCH_WINDOW,
    MAX_REINDEX_CHUNKS,
    Budget,
    RetentionJob,
    RetentionStats,
    SweepResult,
    keep_before,
    load_jobs,
    reindex_span,
    sweep_table,
)

NOW = datetime(2026, 8, 24, 3, 0, tzinfo=UTC)  # 示例当前时刻
TABLE = uuid.UUID("0192f0c0-0000-7000-8000-0000000000b1")  # 示例台账标识
OTHER = uuid.UUID("0192f0c0-0000-7000-8000-0000000000b2")  # 另一台账标识


@dataclass
class FakeSession:
    """记录提交与回滚次数的会话替身。"""

    commits: int = 0
    rollbacks: int = 0

    async def commit(self) -> None:
        """累加提交次数。"""
        self.commits += 1

    async def rollback(self) -> None:
        """累加回滚次数。"""
        self.rollbacks += 1


@dataclass
class SpySessions:
    """记录数据库会话打开次数的测试替身。"""

    opened_one: FakeSession = field(default_factory=FakeSession)
    opened: int = 0

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """累加会话计数并产出替身会话。"""
        self.opened += 1
        yield cast(AsyncSession, self.opened_one)


@dataclass
class FakeCrud:
    """记录删除窗口与索引回收调用的数据访问替身。"""

    oldest: datetime | None = None
    per_window: int = 3
    chunks: list[str] = field(default_factory=list[str])
    locked: set[str] = field(default_factory=set[str])
    windows: list[tuple[uuid.UUID, datetime, datetime]] = field(
        default_factory=list[tuple[uuid.UUID, datetime, datetime]]
    )
    reindexed: list[str] = field(default_factory=list[str])

    async def oldest_ts(
        self, _session: object, table_id: uuid.UUID
    ) -> datetime | None:
        """返回预设的最早记录时间。Args: _session, table_id。"""
        del table_id
        return self.oldest

    async def delete_window(
        self,
        _session: object,
        *,
        table_id: uuid.UUID,
        from_ts: datetime,
        to_ts: datetime,
    ) -> int:
        """记录删除时间窗口并返回预设行数。

        Args: _session, table_id, from_ts, to_ts。
        """
        self.windows.append((table_id, from_ts, to_ts))
        return self.per_window

    async def chunks_in_span(
        self, _session: object, *, since: datetime, until: datetime
    ) -> list[str]:
        """返回预设分块名称列表。Args: _session, since, until。"""
        del since, until
        return list(self.chunks)

    async def reindex_chunk(self, _session: object, name: str) -> None:
        """记录已回收分块或在模拟锁定时抛超时。Args: _session, name。"""
        if name in self.locked:
            raise TimeoutError("拿不到排他锁")
        self.reindexed.append(name)


@pytest.fixture
def crud(monkeypatch: pytest.MonkeyPatch) -> FakeCrud:
    """替换保留期数据访问层并返回替身实例。Args: monkeypatch。"""
    fake = FakeCrud()
    for name in (
        "oldest_ts",
        "delete_window",
        "chunks_in_span",
        "reindex_chunk",
    ):
        monkeypatch.setattr(
            retention_run.retention_crud, name, getattr(fake, name)
        )
    return fake


def job(days: int | None, table_id: uuid.UUID = TABLE) -> RetentionJob:
    """构造清理任务对象。Args: days, table_id。"""
    return RetentionJob(table_id=table_id, code="ledger", retention_days=days)


@pytest.mark.parametrize("days", [None, 0, -1])
def test_a_table_without_a_positive_retention_is_kept_forever(
    days: int | None,
) -> None:
    """验证非正数或空保留天数按永久保留处理。Args: days。"""
    assert keep_before(job(days), NOW) is None


def test_the_retention_boundary_is_that_many_days_before_now() -> None:
    """验证正保留天数正确换算为清理截止时刻。"""
    assert keep_before(job(30), NOW) == NOW - timedelta(days=30)


@pytest.mark.parametrize("days", [1_000_000, 2_000_000_000])
def test_a_retention_older_than_the_calendar_keeps_everything(
    days: int,
) -> None:
    """验证超出日历范围的保留天数按永久保留处理。Args: days。"""
    assert keep_before(job(days), NOW) is None


async def test_a_table_kept_forever_never_even_opens_a_session(
    crud: FakeCrud,
) -> None:
    """验证永久保留的台账不打开数据库会话。Args: crud。"""
    sessions = SpySessions()
    result = await sweep_table(
        cast(retention_run.Sessions, sessions),
        job(None),
        now=NOW,
        budget=Budget(100),
    )
    assert result == retention_run.NOTHING
    assert sessions.opened == 0
    assert crud.windows == []


async def test_a_table_whose_oldest_row_is_within_retention_deletes_nothing(
    crud: FakeCrud,
) -> None:
    """验证最早记录在保留期内的台账不执行删除。Args: crud。"""
    crud.oldest = NOW - timedelta(days=3)
    result = await sweep_table(
        cast(retention_run.Sessions, SpySessions()),
        job(30),
        now=NOW,
        budget=Budget(100),
    )
    assert result.rows == 0
    assert crud.windows == []


async def test_an_empty_table_deletes_nothing(crud: FakeCrud) -> None:
    """验证空台账不执行删除。Args: crud。"""
    crud.oldest = None
    result = await sweep_table(
        cast(retention_run.Sessions, SpySessions()),
        job(30),
        now=NOW,
        budget=Budget(100),
    )
    assert result.rows == 0
    assert crud.windows == []


async def test_the_delete_is_sliced_into_chunk_wide_windows(
    crud: FakeCrud,
) -> None:
    """验证删除操作按固定窗口连续切分至保留边界。Args: crud。"""
    cutoff = NOW - timedelta(days=30)
    crud.oldest = cutoff - BATCH_WINDOW * 2 - timedelta(days=1)
    await sweep_table(
        cast(retention_run.Sessions, SpySessions()),
        job(30),
        now=NOW,
        budget=Budget(1_000),
    )
    starts = [start for _table, start, _stop in crud.windows]
    stops = [stop for _table, _start, stop in crud.windows]
    assert starts[0] == crud.oldest
    assert starts[1:] == stops[:-1]
    assert stops[-1] == cutoff
    assert all(stop - start <= BATCH_WINDOW for _t, start, stop in crud.windows)


async def test_every_batch_commits_on_its_own(crud: FakeCrud) -> None:
    """验证每个删除批次均独立提交。Args: crud。"""
    sessions = SpySessions()
    crud.oldest = NOW - timedelta(days=30) - BATCH_WINDOW * 2
    await sweep_table(
        cast(retention_run.Sessions, sessions),
        job(30),
        now=NOW,
        budget=Budget(1_000),
    )
    assert sessions.opened_one.commits == len(crud.windows)


async def test_the_budget_stops_the_sweep_at_a_batch_boundary(
    crud: FakeCrud,
) -> None:
    """验证达到行数预算后在批次边界停止继续删除。Args: crud。"""
    crud.oldest = NOW - timedelta(days=30) - BATCH_WINDOW * 10
    crud.per_window = 4
    budget = Budget(5)
    result = await sweep_table(
        cast(retention_run.Sessions, SpySessions()),
        job(30),
        now=NOW,
        budget=budget,
    )
    assert len(crud.windows) == 2
    assert result.rows == 8
    assert budget.is_exhausted is True


async def test_the_sweep_reports_the_span_it_actually_touched(
    crud: FakeCrud,
) -> None:
    """验证清理结果返回实际处理的时间跨度。Args: crud。"""
    cutoff = NOW - timedelta(days=30)
    crud.oldest = cutoff - BATCH_WINDOW
    result = await sweep_table(
        cast(retention_run.Sessions, SpySessions()),
        job(30),
        now=NOW,
        budget=Budget(100),
    )
    assert result.span == (crud.oldest, cutoff)


async def test_a_sweep_that_deleted_nothing_reports_no_span(
    crud: FakeCrud,
) -> None:
    """验证未删除任何行时不返回时间跨度。Args: crud。"""
    crud.oldest = NOW - timedelta(days=40)
    crud.per_window = 0
    result = await sweep_table(
        cast(retention_run.Sessions, SpySessions()),
        job(30),
        now=NOW,
        budget=Budget(100),
    )
    assert result.rows == 0
    assert result.span is None


def test_the_budget_never_goes_below_one_row() -> None:
    """验证预算上限最小钳制为一行。"""
    assert Budget(0).max_rows == 1
    assert Budget(-5).max_rows == 1


def test_the_budget_ignores_a_negative_row_count() -> None:
    """验证预算累加忽略负行数。"""
    budget = Budget(10)
    budget.add(-3)
    assert budget.used == 0


def test_the_stats_take_the_widest_span_across_tables() -> None:
    """验证统计结果聚合多表的最宽时间跨度与总行数。"""
    stats = RetentionStats()
    early = datetime(2026, 1, 1, tzinfo=UTC)
    late = datetime(2026, 6, 1, tzinfo=UTC)
    stats.absorb(job(30), SweepResult(rows=1, span=(late, late)))
    stats.absorb(job(30, OTHER), SweepResult(rows=2, span=(early, early)))
    assert stats.span() == (early, late)
    assert stats.rows == 3


def test_the_stats_only_list_the_tables_that_actually_lost_rows() -> None:
    """验证统计结果仅收录实际删除了数据的台账。"""
    stats = RetentionStats()
    stats.absorb(job(30), SweepResult(rows=0, span=None))
    assert stats.swept == []
    assert stats.span() is None


async def test_a_chunk_whose_name_looks_wrong_is_never_reindexed(
    crud: FakeCrud,
) -> None:
    """验证跳过名称不合法的分块。Args: crud。"""
    crud.chunks = ["_timescaledb_internal._hyper_1_1", "bad; DROP TABLE x"]
    done = await reindex_span(
        cast(retention_run.Sessions, SpySessions()),
        span=(NOW - timedelta(days=40), NOW),
    )
    assert done == 1
    assert crud.reindexed == ["_timescaledb_internal._hyper_1_1"]


async def test_a_chunk_that_cannot_be_locked_is_skipped_not_raised(
    crud: FakeCrud,
) -> None:
    """验证锁超时分块会回滚并跳过且不中断其余分块。Args: crud。"""
    sessions = SpySessions()
    crud.chunks = ["chunk_a", "chunk_b"]
    crud.locked = {"chunk_a"}
    done = await reindex_span(
        cast(retention_run.Sessions, sessions),
        span=(NOW - timedelta(days=40), NOW),
    )
    assert done == 1
    assert crud.reindexed == ["chunk_b"]
    assert sessions.opened_one.rollbacks == 1


async def test_reindexing_is_capped_so_the_exclusive_lock_stays_bounded(
    crud: FakeCrud,
) -> None:
    """验证单轮回收索引的分块数量受上限约束。Args: crud。"""
    crud.chunks = [f"chunk_{index}" for index in range(MAX_REINDEX_CHUNKS + 5)]
    done = await reindex_span(
        cast(retention_run.Sessions, SpySessions()),
        span=(NOW - timedelta(days=40), NOW),
    )
    assert done == MAX_REINDEX_CHUNKS


async def test_a_broken_reindex_stage_never_fails_the_sweep(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证分块查询失败时索引回收静默返回零。Args: monkeypatch。"""

    async def explode(*_args: object, **_kwargs: object) -> list[str]:
        """抛出异常模拟查询失败。Args: _args, _kwargs。"""
        raise RuntimeError("元数据查询挂了")

    monkeypatch.setattr(retention_run.retention_crud, "chunks_in_span", explode)
    done = await reindex_span(
        cast(retention_run.Sessions, SpySessions()),
        span=(NOW - timedelta(days=40), NOW),
    )
    assert done == 0


async def test_loading_jobs_keeps_whatever_the_database_answered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证加载任务列表时原样保留空保留天数。Args: monkeypatch。"""

    async def with_retention(
        _session: object,
    ) -> list[tuple[uuid.UUID, str, int | None]]:
        """返回包含正数与空保留天数的模拟行。Args: _session。"""
        return [(TABLE, "kept", 30), (OTHER, "forever", None)]

    monkeypatch.setattr(
        retention_run.table_crud, "with_retention", with_retention
    )
    jobs = await load_jobs(cast(retention_run.Sessions, SpySessions()))
    assert [item.retention_days for item in jobs] == [30, None]
    assert keep_before(jobs[1], NOW) is None


@dataclass
class _Dialect:
    """方言名称占位对象。"""

    name: str


@dataclass
class _Bind:
    """绑定方言信息的占位对象。"""

    dialect: _Dialect


@dataclass
class DialectSession(FakeSession):
    """记录执行语句并暴露指定方言名的会话替身。"""

    dialect_name: str = "postgresql"
    statements: list[str] = field(default_factory=list[str])

    def get_bind(self) -> _Bind:
        """返回包含方言信息的绑定对象。"""
        return _Bind(dialect=_Dialect(name=self.dialect_name))

    async def execute(self, statement: object, *_args: object) -> object:
        """记录执行语句文本并返回占位对象。Args: statement, _args。"""
        self.statements.append(str(statement))
        return object()


async def test_delete_windows_sets_pg_statement_timeout_per_batch(
    crud: FakeCrud,
) -> None:
    """验证 PostgreSQL 每批删除均设置本地语句超时。Args: crud。"""
    session = DialectSession(dialect_name="postgresql")
    sessions = SpySessions(opened_one=session)
    crud.oldest = NOW - timedelta(days=30) - BATCH_WINDOW * 2
    await sweep_table(
        cast(retention_run.Sessions, sessions),
        job(30),
        now=NOW,
        budget=Budget(1_000),
    )
    timeout_sqls = [
        sql
        for sql in session.statements
        if "SET LOCAL statement_timeout" in sql
    ]
    assert len(timeout_sqls) == len(crud.windows)


async def test_delete_windows_skips_statement_timeout_on_sqlite(
    crud: FakeCrud,
) -> None:
    """验证 SQLite 方言下跳过删除语句超时设置。Args: crud。"""
    session = DialectSession(dialect_name="sqlite")
    sessions = SpySessions(opened_one=session)
    crud.oldest = NOW - timedelta(days=30) - BATCH_WINDOW
    await sweep_table(
        cast(retention_run.Sessions, sessions),
        job(30),
        now=NOW,
        budget=Budget(1_000),
    )
    assert session.statements == []


async def test_reindex_sets_pg_statement_timeout_per_chunk(
    crud: FakeCrud,
) -> None:
    """验证 PostgreSQL 每个分块回收索引时设置语句超时。Args: crud。"""
    session = DialectSession(dialect_name="postgresql")
    sessions = SpySessions(opened_one=session)
    crud.chunks = ["chunk_a", "chunk_b"]
    done = await reindex_span(
        cast(retention_run.Sessions, sessions),
        span=(NOW - timedelta(days=40), NOW),
    )
    assert done == 2
    timeout_sqls = [
        sql
        for sql in session.statements
        if "SET LOCAL statement_timeout" in sql
    ]
    assert len(timeout_sqls) == 2


async def test_reindex_skips_statement_timeout_on_sqlite(
    crud: FakeCrud,
) -> None:
    """验证 SQLite 方言下跳过索引回收语句超时设置。Args: crud。"""
    session = DialectSession(dialect_name="sqlite")
    sessions = SpySessions(opened_one=session)
    crud.chunks = ["chunk_a"]
    done = await reindex_span(
        cast(retention_run.Sessions, sessions),
        span=(NOW - timedelta(days=40), NOW),
    )
    assert done == 1
    assert session.statements == []
