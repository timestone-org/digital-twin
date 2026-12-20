"""守通用轮询：读数按位置配点位、单轮失败不拆会话、叫停不必等满一个周期。"""

import asyncio

from collector_server.apps.collect.drivers.base import Sample
from collector_server.apps.collect.runtime.poller import (
    MIN_POLL_INTERVAL_MS,
    PollLoop,
    PollOptions,
    next_deadline,
)

TS_MS = 1_767_323_045_000  # 测试用固定时间戳毫秒值


class StubDriver:
    """只回读数的假驱动。"""

    def __init__(
        self,
        samples: list[Sample | None],
        *,
        error: Exception | None = None,
    ) -> None:
        """初始化假驱动预设样本与异常。Args: samples, error。"""
        self.samples = samples
        self.error = error
        self.calls = 0
        self.asked: tuple[str, ...] = ()

    async def read_many(self, point_codes: list[str]) -> list[Sample | None]:
        """返回预设样本或抛出异常。Args: point_codes。"""
        self.calls += 1
        self.asked = tuple(point_codes)
        if self.error is not None:
            raise self.error
        return self.samples


def _collector() -> tuple[list[tuple[str, object, int, str]], object]:
    """创建采集结果记录列表与回调函数。"""
    seen: list[tuple[str, object, int, str]] = []

    def sink(point_code: str, value: object, ts_ms: int, quality: str) -> None:
        """记录单条上报样本。Args: point_code, value, ts_ms, quality。"""
        seen.append((point_code, value, ts_ms, quality))

    return seen, sink


async def test_readings_are_fed_in_the_requested_order() -> None:
    """验证读数按请求点位顺序写入回调。"""
    seen, sink = _collector()
    loop = PollLoop(
        driver=StubDriver([(1.0, TS_MS, "good"), (2.0, TS_MS, "bad")]),
        sink=sink,
        options=PollOptions(point_codes=("a", "b"), interval_ms=1000),
    )
    await loop.tick()
    assert seen == [
        ("a", 1.0, TS_MS, "good"),
        ("b", 2.0, TS_MS, "bad"),
    ]


async def test_empty_point_table_asks_nobody() -> None:
    """验证空点位表不发起驱动读取。"""
    driver = StubDriver([])
    loop = PollLoop(
        driver=driver,
        sink=lambda *_: None,
        options=PollOptions(point_codes=(), interval_ms=1000),
    )
    await loop.tick()
    assert driver.calls == 0


async def test_read_failure_skips_the_round_without_raising() -> None:
    """验证单轮读取异常不抛出并将点位记为坏质量。"""
    seen, sink = _collector()
    loop = PollLoop(
        driver=StubDriver([], error=TimeoutError()),
        sink=sink,
        options=PollOptions(point_codes=("a",), interval_ms=1000),
    )
    await loop.tick()
    assert len(seen) == 1
    assert seen[0][0] == "a"
    assert seen[0][1] is None
    assert seen[0][3] == "bad"


async def test_short_result_is_dropped_instead_of_shifting_values() -> None:
    """验证结果长度不匹配时整轮标坏而不发生错位。"""
    seen, sink = _collector()
    loop = PollLoop(
        driver=StubDriver([(1.0, TS_MS, "good")]),
        sink=sink,
        options=PollOptions(point_codes=("a", "b"), interval_ms=1000),
    )
    await loop.tick()
    assert [entry[0] for entry in seen] == ["a", "b"]
    assert all(entry[3] == "bad" for entry in seen)


async def test_stop_ends_the_loop_without_waiting_a_full_period() -> None:
    """验证停止信号可立即终止轮询循环。"""
    driver = StubDriver([(1.0, TS_MS, "good")])
    loop = PollLoop(
        driver=driver,
        sink=lambda *_: None,
        options=PollOptions(point_codes=("a",), interval_ms=60_000),
    )
    task = asyncio.create_task(loop.run())
    await asyncio.sleep(0)
    loop.stop()
    async with asyncio.timeout(1):
        await task
    assert driver.calls >= 1


async def test_stop_before_the_task_starts_is_not_swallowed() -> None:
    """验证任务启动前的停止信号不会被吞掉。"""
    driver = StubDriver([(1.0, TS_MS, "good")])
    loop = PollLoop(
        driver=driver,
        sink=lambda *_: None,
        options=PollOptions(point_codes=("a",), interval_ms=60_000),
    )
    task = asyncio.create_task(loop.run())
    loop.stop()
    async with asyncio.timeout(1):
        await task
    assert driver.calls == 0


def test_poll_interval_never_goes_below_the_floor() -> None:
    """验证轮询周期不会低于最小下限。"""
    loop = PollLoop(
        driver=StubDriver([]),
        sink=lambda *_: None,
        options=PollOptions(point_codes=("a",), interval_ms=1),
    )
    assert loop._interval_s == MIN_POLL_INTERVAL_MS / 1000


def test_point_periods_respect_source_floor() -> None:
    """验证点位采样周期不低于所属数据源周期下限。"""
    loop = PollLoop(
        driver=StubDriver([]),
        sink=lambda *_: None,
        options=PollOptions(
            point_codes=("fast", "slow"),
            interval_ms=1000,
            point_period_ms={"fast": 100, "slow": 5000},
        ),
    )
    assert loop._period_s == {"fast": 1.0, "slow": 5.0}


def test_overrun_skips_missed_deadlines_without_catchup() -> None:
    """验证超期后跳过错过的截止时刻而不补跑。"""
    assert next_deadline(10.0, 1.0, 12.3) == 13.0
    assert next_deadline(10.0, 1.0, 10.2) == 11.0


async def test_deferred_none_samples_are_skipped_without_feeding_bad() -> None:
    """验证返回 None 的顺延点位被跳过而不上报坏质量。"""
    seen, sink = _collector()
    loop = PollLoop(
        driver=StubDriver([(1.0, TS_MS, "good"), None, (None, TS_MS, "bad")]),
        sink=sink,
        options=PollOptions(point_codes=("a", "b", "c"), interval_ms=1000),
    )
    await loop.tick()
    assert seen == [
        ("a", 1.0, TS_MS, "good"),
        ("c", None, TS_MS, "bad"),
    ]


async def test_budget_deferred_points_retry_on_next_poll_interval() -> None:
    """因单轮预算返回 None 的点位只顺延一个轮询周期，不得跳过整段采样周期。"""
    asked_rounds: list[tuple[str, ...]] = []
    second_done = asyncio.Event()
    seen, sink = _collector()

    class _BudgetedDriver:
        """首轮顺延部分点位的预算测试驱动。"""

        async def read_many(
            self, point_codes: list[str]
        ) -> list[Sample | None]:
            """首轮返回顺延结果，后续轮返回正常值。Args: point_codes。"""
            asked_rounds.append(tuple(point_codes))
            if len(asked_rounds) == 1:
                return [(1.0, TS_MS, "good"), None]
            second_done.set()
            return [(2.0, TS_MS + 1, "good") for _ in point_codes]

    loop = PollLoop(
        driver=_BudgetedDriver(),
        sink=sink,
        options=PollOptions(
            point_codes=("a", "b"),
            interval_ms=50,
            point_period_ms={"a": 60_000, "b": 60_000},
        ),
    )
    task = asyncio.create_task(loop.run())
    try:
        async with asyncio.timeout(1):
            await second_done.wait()
    finally:
        loop.stop()
        async with asyncio.timeout(1):
            await task

    assert asked_rounds[0] == ("a", "b")
    assert asked_rounds[1] == ("b",)
    assert seen == [
        ("a", 1.0, TS_MS, "good"),
        ("b", 2.0, TS_MS + 1, "good"),
    ]
