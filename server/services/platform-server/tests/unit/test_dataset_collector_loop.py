"""验证采集循环的租约控制、开关读取、逐表隔离与停机排空行为。"""

import asyncio
import contextlib
import uuid
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.crud import RecordWindow
from platform_server.apps.dataset.formula import ColumnFormula, build_plan
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable
from platform_server.apps.dataset.services import (
    collect_run,
)
from platform_server.apps.dataset.services import (
    collector as loop_module,
)
from platform_server.apps.dataset.services.aggregate import BucketWindow
from platform_server.apps.dataset.services.collect_run import (
    RunLimits,
    RunOutcome,
    manual_defaults,
)
from platform_server.apps.dataset.services.collector import (
    CollectorContext,
    DatasetCollector,
    knobs_of,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.lease import Lease
from platform_server.settings import Settings
from unit.dataset_fakes import FakeHistory, FakeSetSink
from unit.publish_fakes import FakeLease
from unit.wiring_fakes import build_settings

FIRST_TABLE = uuid.UUID("0192f0c0-0000-7000-8000-0000000000a1")  # 首个测试台账
SECOND_TABLE = uuid.UUID("0192f0c0-0000-7000-8000-0000000000a2")  # 次个测试台账


@dataclass
class SpySessions:
    """记录会话开启次数的测试会话工厂。"""

    opened: int = 0

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """递增计数并产出占位会话。"""
        self.opened += 1
        yield cast(AsyncSession, None)


@dataclass
class SpyRuns:
    """记录采集目标并按配置抛出异常的测试执行桩。"""

    seen: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    failures: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    # 首个台账被访问时置位
    touched: asyncio.Event = field(default_factory=asyncio.Event)

    async def collect_table(
        self,
        sessions: SpySessions,
        _context: object,
        *,
        table_id: uuid.UUID,
        now: datetime,
        limits: RunLimits,
    ) -> RunOutcome:
        """记录单表采集调用并按需抛出故障。

        Args: sessions, _context, table_id, now, limits。
        """
        del now
        async with sessions.session():
            self.seen.append(table_id)
        self.touched.set()
        if table_id in self.failures:
            raise RuntimeError("这张表算不动")
        return RunOutcome(
            table_code=str(table_id),
            buckets=limits.max_buckets_per_tick,
            written=1,
            watermark=None,
            is_awaiting_columns=False,
        )


def make_context(sessions: SpySessions, settings: Settings) -> CollectorContext:
    """构造测试用采集循环上下文。Args: sessions, settings。"""
    return CollectorContext(
        database=sessions,
        history=FakeHistory(),
        dirty=DatasetDirtyLog(sink=FakeSetSink()),
        settings=settings,
    )


@pytest.fixture
def wired(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease]:
    """装配包含假租约、假会话与假采集桩的循环实例。Args: monkeypatch。"""
    sessions = SpySessions()
    runs = SpyRuns()
    lease = FakeLease()
    settings = build_settings()
    monkeypatch.setattr(loop_module, "collect_table", runs.collect_table)
    _stub_tables(monkeypatch, [FIRST_TABLE, SECOND_TABLE])
    _stub_knobs(monkeypatch, {"dataset_enabled": True})
    collector = DatasetCollector(
        context=make_context(sessions, settings), lease=cast(Lease, lease)
    )
    return collector, sessions, runs, lease


def _stub_tables(
    monkeypatch: pytest.MonkeyPatch, table_ids: list[uuid.UUID]
) -> None:
    """替换待采集台账列表查询。Args: monkeypatch, table_ids。"""

    async def aggregating_ids(_session: object) -> list[uuid.UUID]:
        """返回预置台账标识副本。Args: _session。"""
        return list(table_ids)

    monkeypatch.setattr(
        loop_module.table_crud, "aggregating_ids", aggregating_ids
    )


def _stub_knobs(
    monkeypatch: pytest.MonkeyPatch, values: Mapping[str, object]
) -> None:
    """替换运行参数读取结果。Args: monkeypatch, values。"""

    async def effective_values(
        _session: object, *, settings: Settings, section: str
    ) -> dict[str, object]:
        """返回预置运行参数字典。Args: _session, settings, section。"""
        del settings, section
        return dict(values)

    monkeypatch.setattr(
        loop_module.param_service, "effective_values", effective_values
    )


async def test_a_tick_without_the_lease_never_opens_a_session(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
) -> None:
    """验证未持有租约时采集节拍不开启会话且不执行采集。Args: wired。"""
    collector, sessions, runs, lease = wired
    lease.is_grantable = False
    await collector.tick()
    assert collector.is_leader is False
    assert sessions.opened == 0
    assert runs.seen == []


async def test_losing_the_lease_stops_the_very_next_tick(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
) -> None:
    """验证失去租约后下一节拍立即停止采集。Args: wired。"""
    collector, _sessions, runs, lease = wired
    await collector.tick()
    assert collector.is_leader is True
    lease.is_renewable = False
    lease.is_grantable = False
    await collector.tick()
    assert collector.is_leader is False
    assert runs.seen == [FIRST_TABLE, SECOND_TABLE]


async def test_an_expired_lease_is_taken_back_in_the_same_tick(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
) -> None:
    """验证租约续约失败但可重新获取时会在当拍恢复采集。Args: wired。"""
    collector, _sessions, runs, lease = wired
    await collector.tick()
    lease.is_renewable = False
    await collector.tick()
    assert collector.is_leader is True
    assert runs.seen == [FIRST_TABLE, SECOND_TABLE] * 2


async def test_losing_the_lease_mid_tick_skips_the_remaining_tables(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证节拍中途失锁会跳过剩余台账。Args: wired, monkeypatch。"""
    collector, _sessions, runs, lease = wired
    original = runs.collect_table

    async def lose_after_first(*args: object, **kwargs: object) -> RunOutcome:
        """在首表执行时模拟租约丢失。Args: args, kwargs。"""
        lease.is_renewable = False
        lease.is_grantable = False
        return await original(
            *args, **kwargs
        )  # pyright: ignore[reportArgumentType, reportCallIssue]

    monkeypatch.setattr(loop_module, "collect_table", lose_after_first)
    await collector.tick()
    assert runs.seen == [FIRST_TABLE]
    assert collector.is_leader is False


async def test_the_switch_is_read_inside_the_tick(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证采集开关在每拍内动态读取生效。Args: wired, monkeypatch。"""
    collector, _sessions, runs, _lease = wired
    await collector.tick()
    assert runs.seen == [FIRST_TABLE, SECOND_TABLE]
    _stub_knobs(monkeypatch, {"dataset_enabled": False})
    await collector.tick()
    assert runs.seen == [FIRST_TABLE, SECOND_TABLE]
    _stub_knobs(monkeypatch, {"dataset_enabled": True})
    await collector.tick()
    assert runs.seen[-2:] == [FIRST_TABLE, SECOND_TABLE]


async def test_the_switch_off_still_holds_the_lease(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开关关闭期间采集器仍保持租约。Args: wired, monkeypatch。"""
    collector, _sessions, _runs, _lease = wired
    _stub_knobs(monkeypatch, {"dataset_enabled": False})
    await collector.tick()
    assert collector.is_leader is True


async def test_a_table_that_blows_up_does_not_take_the_others_with_it(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
) -> None:
    """验证单表采集异常不影响同拍其他台账执行。Args: wired。"""
    collector, _sessions, runs, _lease = wired
    runs.failures.add(FIRST_TABLE)
    await collector.tick()
    assert runs.seen == [FIRST_TABLE, SECOND_TABLE]


async def test_each_table_gets_its_own_session(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
) -> None:
    """验证每拍内参数、列表与各台账均使用独立会话。Args: wired。"""
    collector, sessions, _runs, _lease = wired
    await collector.tick()
    assert sessions.opened == 4


async def test_stopping_mid_tick_skips_the_remaining_tables(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证节拍中途收到停止信号后跳过后续台账。Args: wired, monkeypatch。"""
    collector, _sessions, runs, _lease = wired
    original = runs.collect_table

    async def stop_after_first(*args: object, **kwargs: object) -> RunOutcome:
        """在首表执行时触发停止信号。Args: args, kwargs。"""
        collector.stop()
        return await original(
            *args, **kwargs
        )  # pyright: ignore[reportArgumentType, reportCallIssue]

    monkeypatch.setattr(loop_module, "collect_table", stop_after_first)
    await collector.tick()
    assert runs.seen == [FIRST_TABLE]


async def test_the_lease_is_only_handed_back_when_it_is_held(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
) -> None:
    """验证仅在持有租约时执行释放操作。Args: wired。"""
    collector, _sessions, _runs, lease = wired
    await collector.release()
    assert "release" not in lease.ledger
    await collector.tick()
    await collector.release()
    assert lease.ledger.count("release") == 1
    assert collector.is_leader is False


async def test_draining_returns_at_once_when_no_tick_is_in_flight(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
) -> None:
    """验证无在途节拍时排空操作立即返回。Args: wired。"""
    collector, _sessions, _runs, _lease = wired
    loop = asyncio.get_running_loop()
    started = loop.time()
    await collector.drain(30.0)
    assert loop.time() - started < 1.0


async def test_the_loop_exits_after_it_is_told_to_stop(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
) -> None:
    """验证收到停止信号后采集循环及时退出。Args: wired。"""
    collector, _sessions, runs, _lease = wired
    task = asyncio.create_task(collector.run())
    try:
        await asyncio.wait_for(runs.touched.wait(), timeout=2.0)
    finally:
        collector.stop()
    await asyncio.wait_for(task, timeout=2.0)
    assert task.done()
    assert runs.seen[0] == FIRST_TABLE


@pytest.mark.parametrize("given", ["很快", True, None])
def test_a_knob_of_the_wrong_shape_falls_back_to_the_environment(
    given: object,
) -> None:
    """验证参数类型不合法时回落至环境默认值。Args: given。"""
    settings = build_settings()
    knobs = knobs_of({"dataset_interval_s": given}, settings)
    assert knobs.interval_s == settings.dataset_interval_s


def test_the_knobs_prefer_the_override_over_the_environment() -> None:
    """验证合法运行参数覆盖环境默认值。"""
    settings = build_settings()
    knobs = knobs_of(
        {"dataset_enabled": True, "dataset_max_buckets_per_tick": 7}, settings
    )
    assert knobs.is_enabled is True
    assert knobs.limits.max_buckets_per_tick == 7


async def test_a_failing_tick_does_not_take_the_loop_down(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单拍异常不会终止采集循环。Args: wired, monkeypatch。"""
    collector, _sessions, runs, _lease = wired
    _stub_knobs(
        monkeypatch, {"dataset_enabled": True, "dataset_interval_s": 0.01}
    )
    asked: list[int] = []

    async def flaky(_session: object) -> list[uuid.UUID]:
        """首次调用抛错、后续返回台账列表。Args: _session。"""
        asked.append(1)
        if len(asked) == 1:
            raise RuntimeError("库抖了一下")
        return [FIRST_TABLE]

    monkeypatch.setattr(loop_module.table_crud, "aggregating_ids", flaky)
    task = asyncio.create_task(collector.run())
    try:
        await asyncio.wait_for(runs.touched.wait(), timeout=5.0)
    finally:
        collector.stop()
    await asyncio.wait_for(task, timeout=5.0)
    assert len(asked) >= 2
    assert runs.seen == [FIRST_TABLE]


async def test_a_quiet_tick_writes_no_summary_line(
    wired: tuple[DatasetCollector, SpySessions, SpyRuns, FakeLease],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无写入节拍不输出汇总日志。Args: wired, monkeypatch。"""
    del wired
    lines: list[str] = []
    monkeypatch.setattr(
        loop_module._logger,  # pyright: ignore[reportPrivateUsage]
        "info",
        lambda event, *_args, **_kwargs: lines.append(event),
    )
    loop_module._log_tick(  # pyright: ignore[reportPrivateUsage]
        [
            RunOutcome(
                table_code="quiet",
                buckets=1,
                written=0,
                watermark=None,
                is_awaiting_columns=False,
            )
        ]
    )
    assert lines == []


async def test_collect_recompute_widens_to_whole_table_when_formula_uses_all(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证存在全表公式时采集重算窗口扩展至整表。Args: monkeypatch。"""
    captured: list[RecordWindow] = []

    async def fake_recompute(
        _session: AsyncSession,
        _scope: ComputeScope,
        *,
        table_id: uuid.UUID,
        window: RecordWindow,
    ) -> None:
        """记录收到的重算窗口。Args: _session, _scope, table_id, window。"""
        del table_id
        captured.append(window)

    monkeypatch.setattr(collect_run, "recompute_range", fake_recompute)
    table = DatasetTable(id=FIRST_TABLE, code="energy", name="能耗")
    start = datetime(2026, 8, 24, 1, 0, tzinfo=UTC)
    end = datetime(2026, 8, 24, 2, 0, tzinfo=UTC)
    window = BucketWindow(
        starts=(start, end), interval=timedelta(hours=1), timezone="UTC"
    )
    whole_scope = ComputeScope(
        build_plan(
            [ColumnFormula("total", "合计", "SUM_ALL({reading})")],
            {"reading", "total"},
        ),
        {},
        UTC,
    )
    row_scope = ComputeScope(
        build_plan(
            [ColumnFormula("doubled", "双倍", "{reading} * 2")],
            {"reading", "doubled"},
        ),
        {},
        UTC,
    )

    async with AsyncSession() as session:
        await collect_run._recompute(  # pyright: ignore[reportPrivateUsage]
            session, table, window, whole_scope
        )
        await collect_run._recompute(  # pyright: ignore[reportPrivateUsage]
            session, table, window, row_scope
        )

    assert captured == [
        RecordWindow(table_id=FIRST_TABLE, since=None, until=None),
        RecordWindow(table_id=FIRST_TABLE, since=start, until=end),
    ]


def _manual_column(key: str, **overrides: Any) -> DatasetColumn:
    """构造测试用人工录入列定义。Args: key, overrides。"""
    fields: dict[str, Any] = {
        "table_id": FIRST_TABLE,
        "key": key,
        "name": key,
        "data_type": "number",
        "source": "manual",
        "agg": "avg",
        "order_index": 0,
        "is_required": False,
    }
    fields.update(overrides)
    return DatasetColumn(**fields)


def test_manual_defaults_coerces_values_like_manual_entry() -> None:
    """验证人工列默认值按目标数据类型转换并忽略无效项。"""
    columns = [
        _manual_column("quota", data_type="number", default_value="42.5"),
        _manual_column("is_checked", data_type="bool", default_value="是"),
        _manual_column("is_disabled", data_type="bool", default_value="false"),
        _manual_column("shift", data_type="string", default_value=7),
        _manual_column("blank", data_type="number", default_value="   "),
        _manual_column("broken", data_type="number", default_value="abc"),
        _manual_column("point", source="point", default_value="99"),
    ]

    result = manual_defaults(columns)

    assert result == {
        "quota": 42.5,
        "is_checked": True,
        "is_disabled": False,
        "shift": "7",
    }
    assert isinstance(result["quota"], float)
    assert isinstance(result["is_checked"], bool)
    assert isinstance(result["is_disabled"], bool)
    assert isinstance(result["shift"], str)
