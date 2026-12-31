"""验证会话建连点位装载复用及撤销行为契约。"""

import asyncio
from collections.abc import Sequence
from typing import Any

from collectwire import STATE_CONNECTING
from unit.test_runtime_session import _session


async def test_revoked_session_does_not_report_a_late_driver_error(
    build_source: Any, build_driver: Any, reporter: Any
) -> None:
    """验证已撤销会话不会上报晚到的驱动连接异常。

    Args: build_source, build_driver, reporter。
    """
    driver = build_driver(connect_error=TimeoutError("现场连接晚超时"))
    driver.connect_gate = asyncio.Event()
    session = _session(build_source(), driver, reporter)
    running = asyncio.create_task(session.run())
    try:
        await asyncio.wait_for(driver.has_entered_connect.wait(), timeout=1)
        session.revoke()
        driver.connect_gate.set()
        await asyncio.wait_for(running, timeout=1)
        assert reporter.states() == [STATE_CONNECTING]
    finally:
        driver.connect_gate.set()
        await session.stop()


async def test_open_loads_points_once_when_source_is_unchanged(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证建连期间点位未变更时仅执行一次 load_points。

    Args: driver, reporter, build_source。
    """
    load_calls = 0
    original_load = driver.load_points

    def counting_load(points: Sequence[Any]) -> int:
        """统计点位装载调用次数并委托原始装载实现。Args: points。"""
        nonlocal load_calls
        load_calls += 1
        return original_load(points)

    driver.load_points = counting_load
    session = _session(build_source(), driver, reporter)
    await session._open()
    assert load_calls == 1
    assert driver.subscribed == ["outlet_temp"]
    session.revoke()
    assert driver.revoked is True


async def test_open_reloads_points_when_apply_runs_during_connect(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证建连阻塞期间收到点位变更会在挂载阶段重新装载最新点位。

    Args: driver, reporter, build_source, build_point。
    """
    loaded_batches: list[list[str]] = []
    original_load = driver.load_points

    def tracking_load(points: Sequence[Any]) -> int:
        """记录每次装载的点位编码列表并委托原始装载实现。Args: points。"""
        loaded_batches.append([point.point_code for point in points])
        return original_load(points)

    driver.load_points = tracking_load
    driver.connect_gate = asyncio.Event()
    session = _session(
        build_source(points=(build_point("initial"),)), driver, reporter
    )
    opening = asyncio.create_task(session._open())
    try:
        await asyncio.wait_for(driver.has_entered_connect.wait(), timeout=2)
        await session.apply(build_source(points=(build_point("updated"),)))
        driver.connect_gate.set()
        await asyncio.wait_for(opening, timeout=2)
        assert loaded_batches == [["initial"], ["updated"]]
        assert driver.subscribed == ["updated"]
    finally:
        driver.connect_gate.set()
        await session.stop()
