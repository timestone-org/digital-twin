"""验证台账保留期清理循环的单活租约、开关与执行锚点契约。"""

import asyncio
import contextlib
import uuid
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.testing import InMemoryCache
from platform_server.apps.dataset.services import retention as loop_module
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.retention import (
    ANCHOR_KEY,
    DatasetRetention,
    RetentionAnchor,
    RetentionContext,
    knobs_of,
)
from platform_server.apps.dataset.services.retention_run import (
    Budget,
    RetentionJob,
    SweepResult,
)
from platform_server.apps.runtime_params import catalog
from platform_server.lease import Lease
from platform_server.settings import Settings
from unit.dataset_fakes import FakeSetSink
from unit.publish_fakes import FakeLease
from unit.wiring_fakes import build_settings

NOW = datetime(2026, 8, 24, 3, 0, tzinfo=UTC)  # 示例当前时刻
DAY = timedelta(days=1)  # 一天周期时长
# 首张示例清理任务
FIRST = RetentionJob(
    table_id=uuid.UUID("0192f0c0-0000-7000-8000-0000000000c1"),
    code="first",
    retention_days=30,
)
# 第二张示例清理任务
SECOND = RetentionJob(
    table_id=uuid.UUID("0192f0c0-0000-7000-8000-0000000000c2"),
    code="second",
    retention_days=90,
)


@dataclass
class SpySessions:
    """记录数据库会话打开次数的测试替身。"""

    opened: int = 0

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """累加会话计数并产出占位会话。"""
        self.opened += 1
        yield cast(AsyncSession, None)


@dataclass
class SpySweeps:
    """记录逐表清理与索引回收调用的测试替身。"""

    seen: list[str] = field(default_factory=list[str])
    failures: set[str] = field(default_factory=set[str])
    rows_each: int = 5
    spans: list[tuple[datetime, datetime]] = field(
        default_factory=list[tuple[datetime, datetime]]
    )
    reindex_calls: list[tuple[datetime, datetime]] = field(
        default_factory=list[tuple[datetime, datetime]]
    )
    #: 首张表开始清理时置位的同步事件
    touched: asyncio.Event = field(default_factory=asyncio.Event)

    async def sweep_table(
        self,
        _sessions: object,
        job: RetentionJob,
        *,
        now: datetime,
        budget: Budget,
    ) -> SweepResult:
        """模拟单表清理并按配置记录或抛出异常。

        Args: _sessions, job, now, budget。
        """
        self.seen.append(job.code)
        self.touched.set()
        if job.code in self.failures:
            raise RuntimeError("这张表删不动")
        budget.add(self.rows_each)
        span = (now - timedelta(days=40), now - timedelta(days=30))
        self.spans.append(span)
        return SweepResult(
            rows=self.rows_each, span=span if self.rows_each else None
        )

    async def reindex_span(
        self, _sessions: object, *, span: tuple[datetime, datetime]
    ) -> int:
        """记录索引回收跨度并返回固定计数。Args: _sessions, span。"""
        self.reindex_calls.append(span)
        return 1


@dataclass
class Wired:
    """封装装配完毕的清理循环及其观测替身。"""

    loop: DatasetRetention
    sessions: SpySessions
    sweeps: SpySweeps
    lease: FakeLease
    cache: InMemoryCache
    dirty: FakeSetSink
    settings: Settings


def make_context(
    sessions: SpySessions,
    cache: InMemoryCache,
    dirty: FakeSetSink,
    settings: Settings,
) -> RetentionContext:
    """构造进程内清理循环上下文。Args: sessions, cache, dirty, settings。"""
    return RetentionContext(
        database=sessions,
        anchor=RetentionAnchor(store=cache),
        dirty=DatasetDirtyLog(sink=dirty),
        settings=settings,
    )


@pytest.fixture
def wired(monkeypatch: pytest.MonkeyPatch) -> Wired:
    """构造已替换全部外部依赖的清理循环夹具。Args: monkeypatch。"""
    sessions = SpySessions()
    sweeps = SpySweeps()
    cache = InMemoryCache()
    dirty = FakeSetSink()
    lease = FakeLease()
    settings = build_settings()
    monkeypatch.setattr(loop_module, "sweep_table", sweeps.sweep_table)
    monkeypatch.setattr(loop_module, "reindex_span", sweeps.reindex_span)
    stub_jobs(monkeypatch, [FIRST, SECOND])
    stub_knobs(monkeypatch, {"dataset_retention_enabled": True})
    stub_now(monkeypatch, NOW)
    return Wired(
        loop=DatasetRetention(
            context=make_context(sessions, cache, dirty, settings),
            lease=cast(Lease, lease),
        ),
        sessions=sessions,
        sweeps=sweeps,
        lease=lease,
        cache=cache,
        dirty=dirty,
        settings=settings,
    )


def stub_jobs(
    monkeypatch: pytest.MonkeyPatch, jobs: list[RetentionJob]
) -> None:
    """替换保留期任务列表加载逻辑。Args: monkeypatch, jobs。"""

    async def load_jobs(_sessions: object) -> list[RetentionJob]:
        """返回预置的清理任务列表。Args: _sessions。"""
        return list(jobs)

    monkeypatch.setattr(loop_module, "load_jobs", load_jobs)


def stub_knobs(
    monkeypatch: pytest.MonkeyPatch, values: Mapping[str, object]
) -> None:
    """替换运行参数有效值读取逻辑。Args: monkeypatch, values。"""

    async def effective_values(
        _session: object, *, settings: Settings, section: str
    ) -> dict[str, object]:
        """返回预置的运行参数字典。Args: _session, settings, section。"""
        del settings, section
        return dict(values)

    monkeypatch.setattr(
        loop_module.param_service, "effective_values", effective_values
    )


def stub_now(monkeypatch: pytest.MonkeyPatch, moment: datetime) -> None:
    """替换当前时间获取函数以固定测试时刻。Args: monkeypatch, moment。"""
    monkeypatch.setattr(loop_module, "utcnow", lambda: moment)


async def test_a_tick_without_the_lease_never_opens_a_session(
    wired: Wired,
) -> None:
    """验证未获取租约时单轮执行不打开会话。Args: wired。"""
    wired.lease.is_grantable = False
    await wired.loop.tick()
    assert wired.loop.is_leader is False
    assert wired.sessions.opened == 0
    assert wired.sweeps.seen == []


async def test_losing_the_lease_stops_the_very_next_tick(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证续租失败后停止后续清理执行。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    wired.lease.is_renewable = False
    await wired.loop.tick()
    assert wired.loop.is_leader is False
    assert wired.sweeps.seen == []


async def test_the_switch_off_deletes_nothing_and_drops_the_anchor(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证关闭开关时不执行删除并清除执行锚点。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    assert ANCHOR_KEY in wired.cache.store
    stub_knobs(monkeypatch, {"dataset_retention_enabled": False})
    await wired.loop.tick()
    assert ANCHOR_KEY not in wired.cache.store
    assert wired.sweeps.seen == []


async def test_the_first_tick_with_the_switch_on_only_anchors(
    wired: Wired,
) -> None:
    """验证开启开关后的首轮仅记录锚点不执行清理。Args: wired。"""
    await wired.loop.tick()
    assert wired.sweeps.seen == []
    assert wired.cache.store[ANCHOR_KEY] != ""


async def test_it_still_waits_when_the_period_has_not_elapsed(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证未满一个周期时跳过清理执行。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + timedelta(hours=23))
    await wired.loop.tick()
    assert wired.sweeps.seen == []


async def test_it_sweeps_once_a_full_period_has_elapsed(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证满一个周期后按序执行各表清理。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.sweeps.seen == ["first", "second"]


async def test_a_switch_off_for_a_year_never_sweeps_on_the_tick_after_it_is_on(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证长期关闭后重新开启仍须等待完整周期。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.sweeps.seen == ["first", "second"]
    stub_knobs(monkeypatch, {"dataset_retention_enabled": False})
    for days in (2, 200, 365):
        stub_now(monkeypatch, NOW + timedelta(days=days))
        await wired.loop.tick()
    stub_knobs(monkeypatch, {"dataset_retention_enabled": True})
    stub_now(monkeypatch, NOW + timedelta(days=366))
    await wired.loop.tick()
    assert wired.sweeps.seen == ["first", "second"]
    stub_now(monkeypatch, NOW + timedelta(days=367))
    await wired.loop.tick()
    assert wired.sweeps.seen == ["first", "second", "first", "second"]


async def test_the_anchor_advances_only_after_a_run_that_really_happened(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证仅在实际执行清理后推进锚点时间。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    anchored = wired.cache.store[ANCHOR_KEY]
    stub_now(monkeypatch, NOW + timedelta(hours=1))
    await wired.loop.tick()
    assert wired.cache.store[ANCHOR_KEY] == anchored
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.cache.store[ANCHOR_KEY] != anchored


async def test_an_unreadable_anchor_is_treated_as_not_anchored(
    wired: Wired,
) -> None:
    """验证无法解析的锚点值按未锚定处理。Args: wired。"""
    wired.cache.store[ANCHOR_KEY] = '"这不是一个时刻"'
    await wired.loop.tick()
    assert wired.sweeps.seen == []


async def test_a_table_that_blows_up_does_not_take_the_others_with_it(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证单表清理异常不影响同轮其他表继续执行。Args: wired, monkeypatch。"""
    wired.sweeps.failures.add("first")
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.sweeps.seen == ["first", "second"]


async def test_a_swept_table_is_reported_dirty(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证已删除数据的台账会被标记为脏。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.dirty.members("platform:dataset:dirty") == {
        "first",
        "second",
    }


async def test_a_table_that_lost_no_rows_is_not_reported_dirty(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证未删除任何行的台账不会被标记为脏。Args: wired, monkeypatch。"""
    wired.sweeps.rows_each = 0
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.dirty.members("platform:dataset:dirty") == set()


async def test_the_row_budget_stops_the_run_between_tables(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证达到行数预算后停止后续表清理并记录告警。Args: wired, monkeypatch。"""
    events: list[str] = []
    monkeypatch.setattr(
        loop_module._logger,  # pyright: ignore[reportPrivateUsage]
        "warning",
        lambda event, *_args, **_kwargs: events.append(event),
    )
    stub_knobs(
        monkeypatch,
        {
            "dataset_retention_enabled": True,
            "dataset_retention_max_rows_per_run": 1,
        },
    )
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.sweeps.seen == ["first"]
    assert "dataset_retention_capped" in events


async def test_the_index_is_only_reclaimed_when_rows_were_really_deleted(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证未删除数据时不触发索引回收。Args: wired, monkeypatch。"""
    wired.sweeps.rows_each = 0
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.sweeps.reindex_calls == []


async def test_the_index_is_reclaimed_over_the_widest_span_swept(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证按本轮清理涉及的最宽时间跨度回收索引。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert len(wired.sweeps.reindex_calls) == 1
    assert wired.sweeps.reindex_calls[0] == wired.sweeps.spans[0]


async def test_stopping_mid_run_skips_the_remaining_tables(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证中途停止信号会跳过剩余未处理的台账。Args: wired, monkeypatch。"""
    await wired.loop.tick()
    original = wired.sweeps.sweep_table

    async def stop_after_first(*args: object, **kwargs: object) -> SweepResult:
        """触发停止信号后透传单表清理调用。Args: args, kwargs。"""
        wired.loop.stop()
        return await original(
            *args, **kwargs
        )  # pyright: ignore[reportArgumentType, reportCallIssue]

    monkeypatch.setattr(loop_module, "sweep_table", stop_after_first)
    stub_now(monkeypatch, NOW + DAY)
    await wired.loop.tick()
    assert wired.sweeps.seen == ["first"]


async def test_the_lease_is_only_handed_back_when_it_is_held(
    wired: Wired,
) -> None:
    """验证仅在持有租约时才执行释放操作。Args: wired。"""
    await wired.loop.release()
    assert "release" not in wired.lease.ledger
    await wired.loop.tick()
    await wired.loop.release()
    assert wired.lease.ledger.count("release") == 1
    assert wired.loop.is_leader is False


async def test_draining_returns_at_once_when_no_run_is_in_flight(
    wired: Wired,
) -> None:
    """验证无在途清理任务时排空操作立即返回。Args: wired。"""
    loop = asyncio.get_running_loop()
    started = loop.time()
    await wired.loop.drain(30.0)
    assert loop.time() - started < 1.0


async def test_the_loop_exits_after_it_is_told_to_stop(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证收到停止信号后循环及时退出。Args: wired, monkeypatch。"""
    stub_knobs(
        monkeypatch,
        {
            "dataset_retention_enabled": True,
            "dataset_retention_interval_s": 0.01,
        },
    )
    await RetentionAnchor(store=wired.cache).write(NOW - DAY)
    task = asyncio.create_task(wired.loop.run())
    try:
        await asyncio.wait_for(wired.sweeps.touched.wait(), timeout=5.0)
    finally:
        wired.loop.stop()
    await asyncio.wait_for(task, timeout=5.0)
    assert task.done()
    assert wired.sweeps.seen[0] == "first"


async def test_a_failing_tick_does_not_take_the_loop_down(
    wired: Wired, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证单轮执行异常不会终止整个清理循环。Args: wired, monkeypatch。"""
    stub_knobs(
        monkeypatch,
        {
            "dataset_retention_enabled": True,
            "dataset_retention_interval_s": 0.01,
        },
    )
    asked: list[int] = []

    async def flaky(_sessions: object) -> list[RetentionJob]:
        """首次调用抛错，后续返回示例任务列表。Args: _sessions。"""
        asked.append(1)
        if len(asked) == 1:
            raise RuntimeError("库抖了一下")
        return [FIRST]

    await wired.loop.tick()
    monkeypatch.setattr(loop_module, "load_jobs", flaky)
    monkeypatch.setattr(loop_module, "utcnow", lambda: NOW + DAY)
    task = asyncio.create_task(wired.loop.run())
    try:
        await asyncio.wait_for(wired.sweeps.touched.wait(), timeout=5.0)
    finally:
        wired.loop.stop()
    await asyncio.wait_for(task, timeout=5.0)
    assert len(asked) >= 2
    assert wired.sweeps.seen == ["first"]


@pytest.mark.parametrize("given", ["很久", True, None])
def test_a_knob_of_the_wrong_shape_falls_back_to_the_environment(
    given: object,
) -> None:
    """验证参数类型不合法时回落到环境默认值。Args: given。"""
    settings = build_settings()
    knobs = knobs_of({"dataset_retention_interval_s": given}, settings)
    assert knobs.interval_s == settings.dataset_retention_interval_s


def test_the_switch_defaults_to_off_when_nothing_overrides_it() -> None:
    """验证未配置覆盖项时保留期清理开关默认关闭。"""
    settings = build_settings()
    assert settings.dataset_retention_enabled is False
    assert knobs_of({}, settings).is_enabled is False


def test_the_knobs_prefer_the_override_over_the_environment() -> None:
    """验证运行参数覆盖值优先于环境默认值。"""
    settings = build_settings()
    knobs = knobs_of(
        {
            "dataset_retention_enabled": True,
            "dataset_retention_max_rows_per_run": 7,
        },
        settings,
    )
    assert knobs.is_enabled is True
    assert knobs.max_rows_per_run == 7


def test_the_lease_outlives_the_longest_period_the_ui_can_ask_for() -> None:
    """验证租约时长大于可配置的最长清理周期。"""
    spec = catalog.spec_of(
        catalog.SECTION_DATASET, "dataset_retention_interval_s"
    )
    assert spec is not None
    assert build_settings().dataset_retention_lease_ttl_s > spec.maximum


async def test_the_anchor_survives_a_write_failure_without_raising() -> None:
    """验证存储故障时锚点读写删除均静默容错。"""

    @dataclass
    class BrokenStore:
        """所有操作均抛出异常的存储替身。"""

        async def get_json(self, key: str) -> object | None:
            """模拟读取失败并抛出异常。Args: key。"""
            del key
            raise RuntimeError("缓存挂了")

        async def set_json(
            self, key: str, value: object, *, ttl_s: int
        ) -> None:
            """模拟写入失败并抛出异常。Args: key, value, ttl_s。"""
            del key, value, ttl_s
            raise RuntimeError("缓存挂了")

        async def delete(self, key: str) -> None:
            """模拟删除失败并抛出异常。Args: key。"""
            del key
            raise RuntimeError("缓存挂了")

    anchor = RetentionAnchor(store=cast(loop_module.AnchorStore, BrokenStore()))
    assert await anchor.read() is None
    await anchor.write(NOW)
    await anchor.clear()
