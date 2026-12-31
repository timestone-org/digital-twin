"""验证回填任务启动引用、异常终态、停机排空与收尾重算行为。"""

import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.testing import InMemoryCache
from platform_server.apps.dataset.crud import RecordWindow
from platform_server.apps.dataset.formula import ColumnFormula, build_plan
from platform_server.apps.dataset.models import DatasetTable
from platform_server.apps.dataset.services import backfill_run
from platform_server.apps.dataset.services.backfill_jobs import (
    STATUS_FAILED,
    BackfillJobs,
    BackfillJobState,
)
from platform_server.apps.dataset.services.backfill_plan import (
    BackfillPlan,
    PlanLimits,
    plan_backfill,
)
from platform_server.apps.dataset.services.backfill_run import BackfillContext
from platform_server.apps.dataset.services.backfill_service import (
    BackfillRunner,
    initial_state,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.record_compute import (
    RecomputeOutcome,
)
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.settings import Settings
from unit.dataset_fakes import FakeHistory, FakeSetSink

SHANGHAI = "Asia/Shanghai"  # 测试业务时区
HOUR = timedelta(hours=1)  # 一小时时间跨度
NOW = datetime(2026, 8, 24, 5, 30, tzinfo=UTC)  # 基准测试时刻
TABLE_ID = uuid.UUID("0192f0c0-0000-7000-8000-0000000000aa")  # 测试台账标识


@dataclass(frozen=True)
class ExplodingSessions:
    """开启会话时立即抛出异常的测试会话工厂。"""

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """打开会话并触发异常。"""
        raise RuntimeError("库连不上")
        yield  # pragma: no cover  # 保持为异步生成器


def a_table() -> DatasetTable:
    """构造按小时聚合的测试台账。"""
    table = DatasetTable()
    table.id = TABLE_ID
    table.code = "shift_output"
    table.collect_mode = "aggregate"
    table.collect_interval_ms = 3_600_000
    table.is_enabled = True
    table.last_collected_ts = None
    return table


def a_runner(settings: Settings) -> BackfillRunner:
    """构造使用失败会话工厂的回填执行器。Args: settings。"""
    return BackfillRunner(
        sessions=ExplodingSessions(),
        history=FakeHistory(),
        dirty=DatasetDirtyLog(sink=FakeSetSink()),
        jobs=BackfillJobs(store=InMemoryCache()),
        settings=settings,
    )


def a_launch(runner: BackfillRunner) -> None:
    """启动一次必然失败的回填任务。Args: runner。"""
    table = a_table()
    plan = plan_backfill(
        table,
        since=NOW - 6 * HOUR,
        until=NOW - 5 * HOUR,
        now=NOW,
        limits=PlanLimits(
            timezone=SHANGHAI, retention_days=None, recompute_tail_buckets=2
        ),
    )
    state = initial_state(table, plan, (NOW - 6 * HOUR, NOW - 5 * HOUR), NOW)
    runner.launch(plan, state, token="token", batch_timeout_s=5.0)


async def test_a_launched_job_is_held_by_a_strong_reference(
    settings: Settings,
) -> None:
    """验证已启动回填任务由执行器强引用持有。Args: settings。"""
    runner = a_runner(settings)

    a_launch(runner)

    assert TABLE_ID in runner.tasks
    await runner.drain(timeout_s=5)


async def test_a_job_that_blows_up_still_lands_a_terminal_state(
    settings: Settings,
) -> None:
    """验证异常退出的回填任务仍会写入失败终态与结束时间。Args: settings。"""
    runner = a_runner(settings)

    a_launch(runner)
    await runner.drain(timeout_s=5)

    found = await runner.jobs.read(TABLE_ID)
    assert found is not None
    assert found["status"] == STATUS_FAILED
    assert found["finished_at"] is not None


async def test_a_finished_job_lets_go_of_its_reference(
    settings: Settings,
) -> None:
    """验证已完成任务会从执行器任务表中移除。Args: settings。"""
    runner = a_runner(settings)
    a_launch(runner)

    await runner.drain(timeout_s=5)
    await asyncio.sleep(0)

    assert runner.tasks == {}


async def test_a_finished_job_releases_the_lock_it_held(
    settings: Settings,
) -> None:
    """验证任务结束后释放其持有的回填锁。Args: settings。"""
    runner = a_runner(settings)
    await runner.jobs.claim(TABLE_ID, "token")
    a_launch(runner)

    await runner.drain(timeout_s=5)

    assert await runner.jobs.claim(TABLE_ID, "next") is True


async def test_stopping_the_runner_raises_the_shutdown_flag(
    settings: Settings,
) -> None:
    """验证停止执行器会置位停机标志。Args: settings。"""
    runner = a_runner(settings)

    runner.stop()

    assert runner.stopped.is_set()


async def test_draining_waits_until_the_running_job_is_done(
    settings: Settings,
) -> None:
    """验证排空操作会等待在途回填任务结束。Args: settings。"""
    runner = a_runner(settings)
    a_launch(runner)
    task = runner.tasks[TABLE_ID]

    await runner.drain(timeout_s=5)

    assert task.done() is True


async def test_draining_with_nothing_running_returns_at_once(
    settings: Settings,
) -> None:
    """验证无在途任务时排空操作立即返回且不抛错。Args: settings。"""
    runner = a_runner(settings)

    async with asyncio.timeout(1):
        await runner.drain(timeout_s=30)

    assert runner.tasks == {}


class QuietSessions:
    """提供未绑定数据库的测试会话工厂。"""

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """返回一个未绑定的会话。"""
        async with AsyncSession() as session:
            yield session


class LostLockJobs(BackfillJobs):
    """续锁始终失败的测试任务存储。"""

    async def renew(self, table_id: uuid.UUID, token: str) -> bool:
        """模拟续锁失败。Args: table_id, token。"""
        del table_id, token
        return False


def a_tail_case(
    jobs: BackfillJobs,
) -> tuple[BackfillContext, BackfillPlan, BackfillJobState]:
    """构造待执行收尾重算的回填上下文与状态。Args: jobs。"""
    table = a_table()
    plan = plan_backfill(
        table,
        since=NOW - 6 * HOUR,
        until=NOW - 5 * HOUR,
        now=NOW,
        limits=PlanLimits(
            timezone=SHANGHAI, retention_days=None, recompute_tail_buckets=2
        ),
    )
    state = initial_state(table, plan, (NOW - 6 * HOUR, NOW - 5 * HOUR), NOW)
    state.written_rows = 3
    context = BackfillContext(
        sessions=QuietSessions(),
        history=FakeHistory(),
        dirty=DatasetDirtyLog(sink=FakeSetSink()),
        jobs=jobs,
        token="token",
        batch_timeout_s=5.0,
        stopped=asyncio.Event(),
    )
    return context, plan, state


async def test_a_lost_lock_before_the_tail_recompute_skips_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证收尾重算前失锁会跳过重算并标记失败。Args: monkeypatch。"""
    recompute = AsyncMock()
    monkeypatch.setattr(backfill_run, "recompute_range", recompute)
    monkeypatch.setattr(
        backfill_run, "_compile", AsyncMock(return_value=object())
    )
    context, plan, state = a_tail_case(LostLockJobs(store=InMemoryCache()))

    await backfill_run._recompute_tail(context, plan, state, [])

    recompute.assert_not_awaited()
    assert state.status == STATUS_FAILED


async def test_a_failed_job_does_not_run_the_tail_recompute(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证已处于失败态的任务不会执行收尾重算。Args: monkeypatch。"""
    recompute = AsyncMock()
    monkeypatch.setattr(backfill_run, "recompute_range", recompute)
    monkeypatch.setattr(
        backfill_run, "_compile", AsyncMock(return_value=object())
    )
    jobs = BackfillJobs(store=InMemoryCache())
    context, plan, state = a_tail_case(jobs)
    assert await jobs.claim(TABLE_ID, "token")
    state.fail("单飞锁已失去", "回填中止")

    await backfill_run._recompute_tail(context, plan, state, [])

    recompute.assert_not_awaited()


def _scope_for(formula: str) -> ComputeScope:
    """构造单公式列的最小求值作用域。Args: formula。"""
    return ComputeScope(
        build_plan(
            [ColumnFormula("out", "输出", formula)],
            {"x", "out"},
        ),
        {},
        UTC,
    )


async def test_a_tail_recompute_over_budget_is_cut_and_said_out_loud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证收尾重算超时会标记截断并记录说明。Args: monkeypatch。"""

    async def slow(*_arguments: object, **_options: object) -> None:
        """模拟超时的重算调用。Args: _arguments, _options。"""
        await asyncio.sleep(5)

    monkeypatch.setattr(backfill_run, "RECOMPUTE_TIMEOUT_S", 0.01)
    monkeypatch.setattr(backfill_run, "recompute_range", slow)
    monkeypatch.setattr(
        backfill_run,
        "_compile",
        AsyncMock(return_value=_scope_for("{x} * 2")),
    )
    jobs = BackfillJobs(store=InMemoryCache())
    context, plan, state = a_tail_case(jobs)
    assert await jobs.claim(TABLE_ID, "token")

    await backfill_run._recompute_tail(context, plan, state, [])

    assert state.is_recompute_truncated is True
    assert any("重算没做完" in note for note in state.notes)


async def test_backfill_recompute_widens_to_whole_table_for_whole_formulas(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证包含全表公式时重算窗口扩展至整表。Args: monkeypatch。"""
    captured: list[RecordWindow] = []

    async def fake_recompute(
        _session: AsyncSession,
        _scope: ComputeScope,
        *,
        table_id: uuid.UUID,
        window: RecordWindow,
    ) -> RecomputeOutcome:
        """记录传入的重算窗口并返回固定结果。

        Args: _session, _scope, table_id, window。
        """
        del table_id
        captured.append(window)
        return RecomputeOutcome(1, 0, False, 100)

    monkeypatch.setattr(backfill_run, "recompute_range", fake_recompute)
    jobs = BackfillJobs(store=InMemoryCache())
    context, plan, state = a_tail_case(jobs)

    monkeypatch.setattr(
        backfill_run,
        "_compile",
        AsyncMock(return_value=_scope_for("SUM_ALL({x})")),
    )
    await backfill_run._recompute_window(  # pyright: ignore[reportPrivateUsage]
        context, plan, state, []
    )
    monkeypatch.setattr(
        backfill_run,
        "_compile",
        AsyncMock(return_value=_scope_for("{x} * 2")),
    )
    await backfill_run._recompute_window(  # pyright: ignore[reportPrivateUsage]
        context, plan, state, []
    )

    assert captured[0] == RecordWindow(
        table_id=TABLE_ID, since=None, until=None
    )
    assert captured[1].table_id == TABLE_ID
    assert captured[1].since == plan.first
    assert captured[1].until is not None
