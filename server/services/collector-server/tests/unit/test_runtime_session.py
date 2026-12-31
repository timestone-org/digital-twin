"""验证数据源会话的采集模式、状态上报、退避重试与点位变更契约。"""

import asyncio
from collections.abc import Sequence
from typing import Any

import pytest

from collector_server.apps.collect.drivers.base import (
    DriverCapabilities,
    DriverConnection,
    DriverNotConnected,
    RejectedPoint,
)
from collector_server.apps.collect.drivers.http.driver import HttpDriver
from collector_server.apps.collect.drivers.modbus_tcp.driver import (
    ModbusTcpDriver,
)
from collector_server.apps.collect.drivers.s7.driver import S7Driver
from collector_server.apps.collect.runtime.session import (
    BASE_BACKOFF_S,
    SessionOptions,
    SourceSession,
    backoff_delay_s,
    jitter,
)
from collectwire import (
    READ_MODE_POLL,
    STATE_CONNECTING,
    STATE_OFFLINE,
    STATE_ONLINE,
)

# 默认会话选项
OPTIONS = SessionOptions(heartbeat_interval_s=0.01, max_backoff_s=30.0)
NO_ABILITIES = DriverCapabilities(  # 不支持订阅浏览写入的能力集
    is_subscribe_supported=False,
    is_browse_supported=False,
    is_write_supported=False,
)
# 足够让排队的任务走到下一个等待点；纯调度，不依赖时间
PLENTY_OF_TURNS = 20


async def _until(is_done: Any, *, timeout_s: float = 3.0) -> None:
    """等待条件成立。Args: is_done, timeout_s。"""
    async with asyncio.timeout(timeout_s):
        while not is_done():  # noqa: ASYNC110
            await asyncio.sleep(0)


def _session(source: Any, driver: Any, reporter: Any) -> SourceSession:
    """构造测试用数据源会话。Args: source, driver, reporter。"""
    return SourceSession(
        source=source,
        driver=driver,
        sink=lambda *_: None,
        options=OPTIONS,
        reporter=reporter,
    )


def test_jitter_stays_inside_the_unit_interval() -> None:
    """验证抖动值始终位于半开区间 [0, 1)。"""
    assert all(0.0 <= jitter() < 1.0 for _ in range(50))


@pytest.mark.parametrize(
    ("attempt", "ratio", "expected"),
    [
        (1, 0.0, 1.0),
        (1, 1.0, 2.0),
        (3, 0.0, 4.0),
        (30, 0.0, 15.0),
    ],
    ids=["first-no-jitter", "first-full-jitter", "third", "capped"],
)
def test_backoff_grows_then_caps(
    attempt: int, ratio: float, expected: float
) -> None:
    """验证退避时长先增长后封顶。Args: attempt, ratio, expected。"""
    assert backoff_delay_s(attempt, max_s=30.0, ratio=ratio) == expected


def test_backoff_base_is_one_second() -> None:
    """验证退避基数为 1 秒。"""
    assert BASE_BACKOFF_S == 1.0


async def test_opening_reports_connecting_then_online(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证建连依次上报连接中与在线。Args: driver, reporter, build_source。"""
    session = _session(build_source(), driver, reporter)
    await session._open()
    assert reporter.states() == ["connecting", "online"]
    assert driver.subscribed == ["outlet_temp"]


async def test_driver_without_subscription_falls_back_to_polling(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    """验证不支持订阅的驱动回退为轮询。
    Args: reporter, build_driver, build_source。"""
    driver = build_driver(capabilities=NO_ABILITIES)
    session = _session(build_source(), driver, reporter)
    await session._open()
    await asyncio.wait_for(driver.has_polled.wait(), timeout=2)
    await session.stop()
    assert driver.subscribed == []
    assert driver.reads[0] == ("outlet_temp",)


async def test_poll_read_mode_polls_even_when_subscription_is_available(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证指定轮询模式时优先轮询。Args: driver, reporter, build_source。"""
    session = _session(build_source(read_mode=READ_MODE_POLL), driver, reporter)
    await session._open()
    await asyncio.sleep(0)
    await session.stop()
    assert driver.subscribed == []


async def test_rejected_points_do_not_stop_the_accepted_ones(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证部分点位被拒不影响其余上线。
    Args: driver, reporter, build_source, build_point。"""
    driver.rejected = (RejectedPoint("broken", "BadNodeIdUnknown"),)
    session = _session(
        build_source(points=(build_point("a"), build_point("broken"))),
        driver,
        reporter,
    )
    await session._open()
    assert session.is_online is True


async def test_online_counts_only_the_points_the_field_accepted(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证在线上报只统计被接受点位。
    Args: driver, reporter, build_source, build_point。"""
    driver.rejected = (RejectedPoint("broken", "BadNodeIdUnknown"),)
    session = _session(
        build_source(points=(build_point("a"), build_point("broken"))),
        driver,
        reporter,
    )
    await session._open()
    assert reporter.reported[-1].point_count == 1


async def test_connecting_counts_nothing_yet(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证连接中状态点位数为零。Args: driver, reporter, build_source。"""
    session = _session(build_source(), driver, reporter)
    await session._open()
    connecting = next(
        status
        for status in reporter.reported
        if status.state == STATE_CONNECTING
    )
    assert connecting.point_count == 0


async def test_going_offline_counts_nothing(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证离线状态点位数为零。Args: driver, reporter, build_source。"""
    session = _session(build_source(), driver, reporter)
    await session._open()
    await session._on_failure(TimeoutError(), 1)
    assert reporter.reported[-1].state == STATE_OFFLINE
    assert reporter.reported[-1].point_count == 0


async def test_polling_counts_every_point_it_reads(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证轮询统计所有参与读取点位。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(
        build_source(
            read_mode=READ_MODE_POLL,
            points=(build_point("a"), build_point("b")),
        ),
        driver,
        reporter,
    )
    await session._open()
    await session.stop()
    assert reporter.reported[1].point_count == 2


async def test_adding_a_point_does_not_reconnect(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证新增点位不触发断线重连。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(build_source(), driver, reporter)
    await session._open()
    await session.apply(
        build_source(points=(build_point("outlet_temp"), build_point("flow")))
    )
    assert driver.is_connected is True
    assert driver.subscribed == ["outlet_temp", "flow"]


async def test_points_added_after_connecting_are_reported(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证建连后追加点位刷新在线数。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(build_source(points=()), driver, reporter)
    await session._open()
    await session.apply(
        build_source(points=(build_point("a"), build_point("b")))
    )
    assert reporter.reported[-1].state == STATE_ONLINE
    assert reporter.reported[-1].point_count == 2


async def test_a_source_that_is_not_connected_reports_nothing_on_apply(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证未建连时应用计划不上报状态。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(build_source(), driver, reporter)
    await session.apply(build_source(points=(build_point("a"),)))
    assert reporter.reported == []


async def test_removing_a_point_unsubscribes_only_that_one(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证移除点位仅退订被移除项。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(
        build_source(points=(build_point("a"), build_point("b"))),
        driver,
        reporter,
    )
    await session._open()
    await session.apply(build_source(points=(build_point("a"),)))
    assert driver.unsubscribed == ["b"]


async def test_transient_failure_is_reported_offline_and_backs_off(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证临时故障上报离线并退避。Args: driver, reporter, build_source。"""
    session = _session(build_source(), driver, reporter)
    delay_s = await session._on_failure(TimeoutError(), 1)
    assert reporter.reported[-1].state == STATE_OFFLINE
    assert reporter.reported[-1].error_category == "transient"
    assert 0 < delay_s <= 2.0


async def test_configuration_errors_wait_the_full_backoff(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证配置错误使用最大退避时长。Args: driver, reporter, build_source。"""
    driver.classify_error = lambda _error: "config"
    session = _session(build_source(), driver, reporter)
    delay_s = await session._on_failure(ValueError("寻址串写错了"), 1)
    assert delay_s == OPTIONS.max_backoff_s


async def _let_others_run() -> None:
    """让已就绪的任务各走到下一个等待点。"""
    for _ in range(PLENTY_OF_TURNS):
        await asyncio.sleep(0)


async def _opening_held_in_subscribe(
    session: SourceSession, driver: Any
) -> asyncio.Task[None]:
    """起 `_open` 并等它卡在订阅里。Args: session, driver。"""
    driver.subscribe_gate = asyncio.Event()
    opening = asyncio.create_task(session._open())
    await asyncio.wait_for(driver.has_entered_subscribe.wait(), timeout=2)
    return opening


async def test_a_plan_change_during_the_first_subscribe_adds_only_the_new_point(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证首次订阅期间仅增订新点位。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(build_source(), driver, reporter)
    opening = await _opening_held_in_subscribe(session, driver)
    applying = asyncio.create_task(
        session.apply(
            build_source(
                points=(build_point("outlet_temp"), build_point("flow"))
            )
        )
    )
    await _let_others_run()
    driver.subscribe_gate.set()
    await asyncio.gather(opening, applying)
    assert driver.subscribed == ["outlet_temp", "flow"]


async def test_a_point_removed_during_the_first_subscribe_is_unsubscribed(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证首次订阅期间删除的点位退订。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(
        build_source(points=(build_point("a"), build_point("b"))),
        driver,
        reporter,
    )
    opening = await _opening_held_in_subscribe(session, driver)
    applying = asyncio.create_task(
        session.apply(build_source(points=(build_point("a"),)))
    )
    await _let_others_run()
    driver.subscribe_gate.set()
    await asyncio.gather(opening, applying)
    assert driver.unsubscribed == ["b"]


async def test_retired_address_notifications_are_ignored_during_unsubscribe(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证退订期间忽略旧地址通知。
    Args: driver, reporter, build_source, build_point。"""
    neighbor = build_point("neighbor")
    original = build_source(points=(build_point("moved"), neighbor))
    updated = build_source(
        points=(build_point("moved", address="ns=2;s=new"), neighbor)
    )
    seen: list[tuple[object, ...]] = []
    session = SourceSession(
        source=original,
        driver=driver,
        sink=lambda *sample: seen.append(sample),
        options=OPTIONS,
        reporter=reporter,
    )

    async def unsubscribe(codes: Sequence[str]) -> int:
        """退订时推送旧地址与邻居点位通知。Args: codes。"""
        driver.sink("moved", 1, 2, "good")
        driver.sink("neighbor", 3, 4, "good")
        return len(codes)

    driver.unsubscribe = unsubscribe
    task = asyncio.create_task(session.run())
    try:
        await asyncio.wait_for(driver.has_entered_subscribe.wait(), timeout=2)
        await session.apply(updated)
        assert seen == [("neighbor", 3, 4, "good")]
    finally:
        await session.stop()
        await task


async def test_a_plan_change_queued_behind_a_revoke_subscribes_nothing(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证吊销后的变更不发起新订阅。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(build_source(), driver, reporter)
    opening = await _opening_held_in_subscribe(session, driver)
    applying = asyncio.create_task(
        session.apply(build_source(points=(build_point("flow"),)))
    )
    await _let_others_run()
    session.revoke()
    driver.subscribe_gate.set()
    await asyncio.gather(opening, applying)
    assert driver.subscribed == ["outlet_temp"]


async def _closing_during_a_held_subscribe(
    session: SourceSession, driver: Any, source: Any
) -> tuple[asyncio.Task[None], asyncio.Task[None]]:
    """让 apply 卡在订阅里时开始拆连接。Args: session, driver, source。"""
    await session._open()
    driver.has_entered_subscribe.clear()
    driver.subscribe_gate = asyncio.Event()
    applying = asyncio.create_task(session.apply(source))
    await asyncio.wait_for(driver.has_entered_subscribe.wait(), timeout=2)
    closing = asyncio.create_task(session._close())
    await _let_others_run()
    return applying, closing


async def test_a_subscribe_answered_during_close_reattaches_on_reconnect(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证关闭期完成的订阅重连后恢复。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(build_source(), driver, reporter)
    applying, closing = await _closing_during_a_held_subscribe(
        session,
        driver,
        build_source(points=(build_point("outlet_temp"), build_point("flow"))),
    )
    driver.subscribe_gate.set()
    await asyncio.gather(applying, closing)
    driver.subscribed.clear()
    await session._open()
    assert driver.subscribed == ["outlet_temp", "flow"]


async def test_closing_drops_the_connection_without_waiting_for_a_subscribe(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证关闭先断连而不等订阅结束。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(build_source(), driver, reporter)
    applying, closing = await _closing_during_a_held_subscribe(
        session,
        driver,
        build_source(points=(build_point("outlet_temp"), build_point("flow"))),
    )
    assert driver.is_connected is False
    driver.subscribe_gate.set()
    await asyncio.gather(applying, closing)


async def test_a_subscribe_held_during_close_keeps_the_close_waiting(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    """验证挂起订阅使关闭等待其完成。
    Args: driver, reporter, build_source, build_point。"""
    session = _session(build_source(), driver, reporter)
    applying, closing = await _closing_during_a_held_subscribe(
        session,
        driver,
        build_source(points=(build_point("outlet_temp"), build_point("flow"))),
    )
    assert closing.done() is False
    driver.subscribe_gate.set()
    await asyncio.gather(applying, closing)


async def test_revoking_cuts_the_subscription_off_from_the_sink(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证吊销后停止向回调投递读数。Args: driver, reporter, build_source。"""
    seen: list[object] = []
    session = SourceSession(
        source=build_source(),
        driver=driver,
        sink=lambda _code, value, _ts_ms, _quality: seen.append(value),
        options=OPTIONS,
        reporter=reporter,
    )
    await session._open()
    driver.sink("outlet_temp", 1.0, 1, "good")
    session.revoke()
    driver.sink("outlet_temp", 2.0, 2, "good")
    assert seen == [1.0]


async def test_stopping_closes_the_connection(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证停止会话会断开驱动连接。Args: driver, reporter, build_source。"""
    session = _session(build_source(), driver, reporter)
    await session._open()
    await session.stop()
    assert driver.is_connected is False
    assert session.is_online is False


async def test_an_open_subscription_says_it_is_subscribing(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证仅打开期间标记订阅中。Args: driver, reporter, build_source。"""
    session = _session(build_source(), driver, reporter)
    assert session.is_subscribing is False
    await session._open()
    assert session.is_subscribing is True
    await session.stop()
    assert session.is_subscribing is False


async def test_a_polling_session_is_not_subscribing(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证轮询会话不标记为订阅中。Args: driver, reporter, build_source。"""
    session = _session(build_source(read_mode=READ_MODE_POLL), driver, reporter)
    await session._open()
    await asyncio.sleep(0)
    is_subscribing = session.is_subscribing
    await session.stop()
    assert is_subscribing is False


async def test_stop_before_the_task_starts_is_not_swallowed(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证启动前停止不被忽略。Args: driver, reporter, build_source。"""
    session = _session(build_source(), driver, reporter)
    task = asyncio.create_task(session.run())
    await session.stop()
    async with asyncio.timeout(2):
        await task
    assert session.is_online is False


async def test_run_keeps_retrying_after_a_refused_connection(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    """验证连接被拒后持续重试并上报离线。
    Args: reporter, build_driver, build_source。"""
    driver = build_driver(connect_error=ConnectionRefusedError())
    session = _session(build_source(), driver, reporter)
    task = asyncio.create_task(session.run())
    await asyncio.wait_for(reporter.has_reported.wait(), timeout=2)
    await session.stop()
    async with asyncio.timeout(3):
        await task
    assert STATE_OFFLINE in reporter.states()


async def test_a_dropped_heartbeat_tears_the_session_down(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    """验证心跳失败断开会话并上报离线。
    Args: reporter, build_driver, build_source。"""
    driver = build_driver(heartbeat_error=ConnectionResetError())
    session = _session(build_source(), driver, reporter)
    task = asyncio.create_task(session.run())
    await _until(lambda: STATE_OFFLINE in reporter.states())
    await session.stop()
    async with asyncio.timeout(3):
        await task
    assert driver.is_connected is False


async def test_a_stop_landing_during_connect_subscribes_nothing(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证建连途中停止不会订阅或上线。Args: driver, reporter, build_source。"""
    driver.connect_gate = asyncio.Event()
    session = _session(build_source(), driver, reporter)
    task = asyncio.create_task(session.run())
    await asyncio.wait_for(driver.has_entered_connect.wait(), timeout=2)
    await session.stop()
    disconnects_before = driver.disconnects
    driver.connect_gate.set()
    async with asyncio.timeout(2):
        await task
    assert driver.subscribed == []
    assert STATE_ONLINE not in reporter.states()
    assert session.is_online is False
    assert driver.disconnects > disconnects_before
    assert driver.is_connected is False


async def test_a_domain_failure_reports_its_own_message(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    """验证领域异常上报自身消息。Args: reporter, build_driver, build_source。"""
    driver = build_driver(
        connect_error=DriverNotConnected("HTTP 采集未在采集进程启用")
    )
    session = _session(build_source(), driver, reporter)
    task = asyncio.create_task(session.run())
    await _until(lambda: STATE_OFFLINE in reporter.states())
    await session.stop()
    async with asyncio.timeout(3):
        await task
    offline = [s for s in reporter.reported if s.state == STATE_OFFLINE]
    assert offline[0].error_detail == "HTTP 采集未在采集进程启用"


async def test_a_foreign_failure_reports_only_its_type(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    """验证外部异常仅上报类名。Args: reporter, build_driver, build_source。"""
    driver = build_driver(connect_error=ConnectionRefusedError("10.0.0.1"))
    session = _session(build_source(), driver, reporter)
    task = asyncio.create_task(session.run())
    await _until(lambda: STATE_OFFLINE in reporter.states())
    await session.stop()
    async with asyncio.timeout(3):
        await task
    offline = [s for s in reporter.reported if s.state == STATE_OFFLINE]
    assert offline[0].error_detail == "ConnectionRefusedError"


async def test_a_source_without_points_reports_why(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    """验证无有效点位数据源上报具体原因。
    Args: reporter, build_driver, build_source。"""
    driver = build_driver(
        capabilities=DriverCapabilities(
            is_subscribe_supported=True,
            is_browse_supported=True,
            is_write_supported=True,
            is_empty_source_connection_supported=False,
        )
    )
    session = _session(build_source(points=()), driver, reporter)
    task = asyncio.create_task(session.run())
    await _until(lambda: STATE_OFFLINE in reporter.states())
    await session.stop()
    async with asyncio.timeout(3):
        await task
    offline = [s for s in reporter.reported if s.state == STATE_OFFLINE]
    assert offline[0].error_detail == "这个数据源没有可读取的有效点位"


async def test_a_stopped_session_reports_itself_offline(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    """验证主动停止上报无错离线态。Args: driver, reporter, build_source。"""
    session = _session(build_source(), driver, reporter)
    task = asyncio.create_task(session.run())
    await _until(lambda: STATE_ONLINE in reporter.states())
    await session.stop()
    async with asyncio.timeout(2):
        await task
    await session.report_stopped()
    last = reporter.reported[-1]
    assert (last.state, last.point_count) == (STATE_OFFLINE, 0)
    assert (last.error_category, last.error_detail) == (None, None)


async def test_live_apply_to_empty_points_tears_down_non_empty_source(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    """验证在线删空点位后断开并转离线。
    Args: reporter, build_driver, build_source。"""
    driver = build_driver(
        capabilities=DriverCapabilities(
            is_subscribe_supported=False,
            is_browse_supported=False,
            is_write_supported=False,
            is_empty_source_connection_supported=False,
        )
    )
    session = SourceSession(
        source=build_source(read_mode=READ_MODE_POLL),
        driver=driver,
        sink=lambda *_args: None,
        options=SessionOptions(heartbeat_interval_s=30.0, max_backoff_s=60.0),
        reporter=reporter,
    )
    task = asyncio.create_task(session.run())
    try:
        await _until(lambda: STATE_ONLINE in reporter.states())
        assert driver.is_connected is True
        await session.apply(build_source(read_mode=READ_MODE_POLL, points=()))
        await _until(lambda: STATE_OFFLINE in reporter.states())
        assert session.is_online is False
        assert driver.is_connected is False
        offline = [s for s in reporter.reported if s.state == STATE_OFFLINE]
        assert offline[-1].error_detail == "这个数据源没有可读取的有效点位"
    finally:
        await session.stop()
        async with asyncio.timeout(2):
            await task


async def test_apply_wakes_offline_backoff_session_immediately(
    reporter: Any, build_driver: Any, build_source: Any, build_point: Any
) -> None:
    """验证补齐点位后唤醒离线退避会话。
    Args: reporter, build_driver, build_source, build_point。"""
    driver = build_driver(
        capabilities=DriverCapabilities(
            is_subscribe_supported=False,
            is_browse_supported=False,
            is_write_supported=False,
            is_empty_source_connection_supported=False,
        )
    )
    session = SourceSession(
        source=build_source(read_mode=READ_MODE_POLL, points=()),
        driver=driver,
        sink=lambda *_args: None,
        options=SessionOptions(heartbeat_interval_s=30.0, max_backoff_s=60.0),
        reporter=reporter,
    )
    task = asyncio.create_task(session.run())
    try:
        await _until(lambda: STATE_OFFLINE in reporter.states())
        assert session.is_online is False
        await session.apply(
            build_source(
                read_mode=READ_MODE_POLL,
                points=(build_point("outlet_temp"),),
            )
        )
        await _until(lambda: STATE_ONLINE in reporter.states(), timeout_s=1.0)
        assert session.is_online is True
    finally:
        await session.stop()
        async with asyncio.timeout(2):
            await task


async def test_invalid_driver_options_construct_session_and_report_offline(
    reporter: Any, build_source: Any
) -> None:
    """验证非法驱动配置在会话内暴露并上报离线。Args: reporter, build_source。"""
    modbus_driver = ModbusTcpDriver(
        connection=DriverConnection(
            endpoint="modbus.tcp://127.0.0.1:502",
            options={"device_id": "999"},
        )
    )
    http_driver = HttpDriver(
        connection=DriverConnection(
            endpoint="http://127.0.0.1:18080/data",
            options={"auth_type": "bearer"},
            password=None,
        )
    )
    s7_driver = S7Driver(
        connection=DriverConnection(
            endpoint="s7://127.0.0.1:102",
            options={"rack": "not-an-int"},
        )
    )
    for driver in (modbus_driver, http_driver, s7_driver):
        reporter.reported.clear()
        session = _session(
            build_source(read_mode=READ_MODE_POLL), driver, reporter
        )
        task = asyncio.create_task(session.run())
        try:
            await _until(lambda: STATE_OFFLINE in reporter.states())
            offline = [s for s in reporter.reported if s.state == STATE_OFFLINE]
            assert offline[-1].error_category == "config"
        finally:
            await session.stop()
            async with asyncio.timeout(2):
                await task


async def test_direct_apply_to_empty_points_closes_driver_without_run_loop(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    """验证未跑循环时应用空点位仍断连。
    Args: reporter, build_driver, build_source。"""
    driver = build_driver(
        capabilities=DriverCapabilities(
            is_subscribe_supported=False,
            is_browse_supported=False,
            is_write_supported=False,
            is_empty_source_connection_supported=False,
        )
    )
    session = _session(build_source(read_mode=READ_MODE_POLL), driver, reporter)
    await session._open()
    await session.apply(build_source(read_mode=READ_MODE_POLL, points=()))
    assert session.is_online is False
    assert driver.is_connected is False
    assert reporter.reported[-1].state == STATE_OFFLINE
