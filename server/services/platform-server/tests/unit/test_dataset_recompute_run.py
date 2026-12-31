"""验证重算任务在失锁中止与进程关停时的取消和收尾契约。"""

import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.testing import InMemoryCache
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable
from platform_server.apps.dataset.services import (
    RecomputeRunner,
    recompute_run,
    record_compute,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.recompute_run import (
    STATUS_RUNNING,
    RecomputeJobState,
)
from platform_server.apps.dataset.services.record_compute import (
    MAX_RECOMPUTE_ROWS,
    RecomputeOutcome,
)
from unit.dataset_fakes import FakeSetSink, recompute_jobs

TABLE_ID = uuid.UUID("01a1aed2-dd19-7216-9ee2-a0102a829d28")  # 示例台账标识
NOW = datetime(2026, 11, 10, 5, 0, tzinfo=UTC)  # 示例当前时刻


class NoSessions:
    """禁止创建数据库会话的占位工厂。"""

    def session(self) -> Any:
        """触发断言以禁止打开会话。"""
        raise AssertionError("这条用例不该开会话")


def a_runner(store: InMemoryCache) -> RecomputeRunner:
    """构造使用内存替身的重算执行器。Args: store。"""
    return RecomputeRunner(
        sessions=NoSessions(),
        dirty=DatasetDirtyLog(sink=FakeSetSink()),
        jobs=recompute_jobs(store),
        timezone=ZoneInfo("Asia/Shanghai"),
        instance="unit",
    )


def a_state() -> RecomputeJobState:
    """构造初始运行中的重算任务状态。"""
    return RecomputeJobState(
        table_id=str(TABLE_ID),
        table_code="t",
        status=STATUS_RUNNING,
        since=None,
        until=None,
        started_at=NOW,
        updated_at=NOW,
    )


@pytest.fixture
def hanging_compute(monkeypatch: pytest.MonkeyPatch) -> asyncio.Event:
    """将重算计算替换为可取消的挂起协程并返回取消事件。Args: monkeypatch。"""
    cancelled = asyncio.Event()

    async def hang(*_args: object) -> object:
        """挂起直至被取消并置位事件。Args: _args。"""
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise
        raise AssertionError("unreachable")

    monkeypatch.setattr(recompute_run, "_recompute_once", hang)
    return cancelled


async def test_losing_the_lock_aborts_the_job_and_cancels_the_work(
    hanging_compute: asyncio.Event, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证丢失任务锁时取消计算且不释放他人锁。

    Args: hanging_compute, monkeypatch。
    """
    monkeypatch.setattr(recompute_run, "RENEW_EVERY_S", 0)
    store = InMemoryCache()
    runner = a_runner(store)
    assert await runner.jobs.claim(TABLE_ID, "someone-else")
    state = a_state()

    await recompute_run.run_recompute(runner.context("mine"), state)

    assert hanging_compute.is_set()
    assert state.status == "failed"
    assert state.error == "重算中止：这张台账的锁已经不在本次任务手上"
    assert not await runner.jobs.claim(TABLE_ID, "third")


async def test_shutdown_cancels_a_running_job_and_records_why(
    hanging_compute: asyncio.Event,
) -> None:
    """验证关停时取消任务、记录原因并释放锁。Args: hanging_compute。"""
    store = InMemoryCache()
    runner = a_runner(store)
    assert await runner.jobs.claim(TABLE_ID, "mine")
    state = a_state()
    runner.launch(state, token="mine")
    await asyncio.sleep(0)

    await runner.drain(timeout_s=0.01)

    assert hanging_compute.is_set()
    found = await runner.jobs.read(TABLE_ID)
    assert found is not None
    assert (found["status"], found["error"]) == ("failed", "进程关停")
    assert found["finished_at"] is not None
    assert await runner.jobs.claim(TABLE_ID, "next")
    assert runner.tasks == {}


async def test_drain_with_nothing_running_returns_at_once() -> None:
    """验证无运行中任务时关停排空立即返回。"""
    runner = a_runner(InMemoryCache())

    await asyncio.wait_for(runner.drain(timeout_s=60), timeout=1)

    assert runner.tasks == {}


class _CountingSessions:
    """记录会话开启次数的异步会话工厂替身。"""

    def __init__(self) -> None:
        """初始化打开次数与模拟会话实例。"""
        self.opened = 0
        self.fake_session = MagicMock(spec=AsyncSession)

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """累加打开次数并产出模拟异步会话。"""
        self.opened += 1
        yield self.fake_session


async def test_recompute_once_short_circuits_empty_plan_without_second_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无公式列时重算直接短路，不再开启第二次会话或加载模型。

    Args: monkeypatch。
    """
    sessions = _CountingSessions()
    runner = RecomputeRunner(
        sessions=sessions,
        dirty=DatasetDirtyLog(sink=FakeSetSink()),
        jobs=recompute_jobs(InMemoryCache()),
        timezone=ZoneInfo("Asia/Shanghai"),
        instance="unit",
    )
    table = DatasetTable(id=TABLE_ID, code="t", name="台账")
    columns = [
        DatasetColumn(
            id=uuid.uuid4(),
            table_id=TABLE_ID,
            key="v",
            name="读数",
            data_type="number",
            source="manual",
        )
    ]
    get_table = AsyncMock(return_value=table)
    prepare_models = AsyncMock()
    recompute_range = AsyncMock()
    monkeypatch.setattr(recompute_run.table_crud, "get", get_table)
    monkeypatch.setattr(
        recompute_run.column_crud,
        "list_by_table",
        AsyncMock(return_value=columns),
    )
    monkeypatch.setattr(recompute_run, "prepare_models", prepare_models)
    monkeypatch.setattr(recompute_run, "recompute_range", recompute_range)

    outcome = await recompute_run._recompute_once(
        runner.context("tok"), a_state()
    )

    assert outcome == RecomputeOutcome(0, 0, False, MAX_RECOMPUTE_ROWS)
    assert sessions.opened == 1
    assert get_table.await_count == 1
    prepare_models.assert_not_awaited()
    recompute_range.assert_not_awaited()


async def test_recompute_once_runs_second_session_when_plan_has_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证仅存在编译失败公式列时重算不短路并落库计算错误。

    Args: monkeypatch。
    """
    sessions = _CountingSessions()
    runner = RecomputeRunner(
        sessions=sessions,
        dirty=DatasetDirtyLog(sink=FakeSetSink()),
        jobs=recompute_jobs(InMemoryCache()),
        timezone=ZoneInfo("Asia/Shanghai"),
        instance="unit",
    )
    table = DatasetTable(id=TABLE_ID, code="t", name="台账")
    columns = [
        DatasetColumn(
            id=uuid.uuid4(),
            table_id=TABLE_ID,
            key="broken",
            name="坏公式",
            data_type="number",
            source="formula",
            formula="{missing} + 1",
        )
    ]
    expected = RecomputeOutcome(2, 2, False, MAX_RECOMPUTE_ROWS)
    prepare_models = AsyncMock(side_effect=lambda _sessions, scope: scope)
    recompute_range = AsyncMock(return_value=expected)
    monkeypatch.setattr(
        recompute_run.table_crud, "get", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        recompute_run.column_crud,
        "list_by_table",
        AsyncMock(return_value=columns),
    )
    monkeypatch.setattr(
        record_compute.table_crud,
        "code_to_id",
        AsyncMock(return_value={"t": TABLE_ID}),
    )
    monkeypatch.setattr(recompute_run, "prepare_models", prepare_models)
    monkeypatch.setattr(recompute_run, "recompute_range", recompute_range)
    monkeypatch.setattr(
        recompute_run, "record_store_of", lambda _session: object()
    )
    monkeypatch.setattr(recompute_run, "mark_dirty", lambda *_args: None)

    outcome = await recompute_run._recompute_once(
        runner.context("tok"), a_state()
    )

    assert outcome == expected
    assert sessions.opened == 2
    prepare_models.assert_awaited_once()
    recompute_range.assert_awaited_once()
