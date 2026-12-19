"""守一条会话的一生：订阅还是轮询、状态上报、失败分类与退避、点位增删。

⚠ 「不支持订阅就降级轮询」与「只改点位不重连」两条如果坏了，表现分别是
「一个不产值的会话」与「每次保存配置断采一次」，都不会报错。
"""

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

OPTIONS = SessionOptions(heartbeat_interval_s=0.01, max_backoff_s=30.0)
NO_ABILITIES = DriverCapabilities(
    is_subscribe_supported=False,
    is_browse_supported=False,
    is_write_supported=False,
)
# 足够让排队的任务走到下一个等待点；纯调度，不依赖时间
PLENTY_OF_TURNS = 20


async def _until(is_done: Any, *, timeout_s: float = 3.0) -> None:
    """等一个条件成立；等不到就让用例失败而不是挂住。

    ⚠ 不用固定 sleep：慢机器上那是必然的偶发失败。

    Args: is_done, timeout_s。
    """
    async with asyncio.timeout(timeout_s):
        # 抑制的理由 —— 等的是同一个事件循环上别的任务推进，不是外部信号；
        # 换成 Event 就要求被测对象为测试多出一个通知点
        while not is_done():  # noqa: ASYNC110
            await asyncio.sleep(0)


def _session(source: Any, driver: Any, reporter: Any) -> SourceSession:
    return SourceSession(
        source=source,
        driver=driver,
        sink=lambda *_: None,
        options=OPTIONS,
        reporter=reporter,
    )


def test_jitter_stays_inside_the_unit_interval() -> None:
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
    assert backoff_delay_s(attempt, max_s=30.0, ratio=ratio) == expected


def test_backoff_base_is_one_second() -> None:
    assert BASE_BACKOFF_S == 1.0


async def test_opening_reports_connecting_then_online(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    session = _session(build_source(), driver, reporter)
    await session._open()
    assert reporter.states() == ["connecting", "online"]
    assert driver.subscribed == ["outlet_temp"]


async def test_driver_without_subscription_falls_back_to_polling(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
    driver = build_driver(capabilities=NO_ABILITIES)
    session = _session(build_source(), driver, reporter)
    await session._open()
    # 等轮询真的问出第一轮，而不是靠 sleep 猜它已经跑过
    await asyncio.wait_for(driver.has_polled.wait(), timeout=2)
    await session.stop()
    assert driver.subscribed == []
    assert driver.reads[0] == ("outlet_temp",)


async def test_poll_read_mode_polls_even_when_subscription_is_available(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    session = _session(build_source(read_mode=READ_MODE_POLL), driver, reporter)
    await session._open()
    await asyncio.sleep(0)
    await session.stop()
    assert driver.subscribed == []


async def test_rejected_points_do_not_stop_the_accepted_ones(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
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
    session = _session(build_source(), driver, reporter)
    await session._open()
    await session._on_failure(TimeoutError(), 1)
    assert reporter.reported[-1].state == STATE_OFFLINE
    assert reporter.reported[-1].point_count == 0


async def test_polling_counts_every_point_it_reads(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
    # 轮询没有「被拒」这回事：读不到的点位每轮回一个 bad 样本，仍然在取数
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
    # 现场就是这么坏的：源先空着连上，点位随后才导进来。不补这一次上报，运行态
    # 行会永远停在建连那一刻的 0，界面报「全都没订上」而现场其实一直在推值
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
    session = _session(build_source(), driver, reporter)
    await session.apply(build_source(points=(build_point("a"),)))
    assert reporter.reported == []


async def test_removing_a_point_unsubscribes_only_that_one(
    driver: Any, reporter: Any, build_source: Any, build_point: Any
) -> None:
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
    session = _session(build_source(), driver, reporter)
    delay_s = await session._on_failure(TimeoutError(), 1)
    assert reporter.reported[-1].state == STATE_OFFLINE
    assert reporter.reported[-1].error_category == "transient"
    assert 0 < delay_s <= 2.0


async def test_configuration_errors_wait_the_full_backoff(
    driver: Any, reporter: Any, build_source: Any
) -> None:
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
    session = _session(build_source(), driver, reporter)
    await session._open()
    await session.stop()
    assert driver.is_connected is False
    assert session.is_online is False


async def test_an_open_subscription_says_it_is_subscribing(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    session = _session(build_source(), driver, reporter)
    assert session.is_subscribing is False
    await session._open()
    assert session.is_subscribing is True
    await session.stop()
    assert session.is_subscribing is False


async def test_a_polling_session_is_not_subscribing(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    # 轮询每一轮都把读数送进准入，心跳到期那条自己会收，不需要补发
    session = _session(build_source(read_mode=READ_MODE_POLL), driver, reporter)
    await session._open()
    await asyncio.sleep(0)
    is_subscribing = session.is_subscribing
    await session.stop()
    assert is_subscribing is False


async def test_stop_before_the_task_starts_is_not_swallowed(
    driver: Any, reporter: Any, build_source: Any
) -> None:
    # ⚠ 中间不许有 `sleep(0)`：叫停落在任务真正跑起来之前。`run()` 开头要是把
    # 停止位清掉，这条会话就一直重连下去，而 supervisor 正 await 它退出
    session = _session(build_source(), driver, reporter)
    task = asyncio.create_task(session.run())
    await session.stop()
    async with asyncio.timeout(2):
        await task
    assert session.is_online is False


async def test_run_keeps_retrying_after_a_refused_connection(
    reporter: Any, build_driver: Any, build_source: Any
) -> None:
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
    # 叫停落在握手途中：握手回来后不许再整批订阅、也不许补报 online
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
    # 领域异常的原文是我们自己写给人看的；只报类名，界面上没人看得懂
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
    # 第三方异常的原文可能带地址等现场细节，只报类名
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
    """不支持空源连接的协议在线删空全部点位后，必须立刻断连转 offline。"""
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
    """离线长退避中的数据源补齐有效点位后，apply 须立刻唤醒恢复上线。"""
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
    """Modbus/HTTP/S7 驱动非法配置延迟到会话内暴露，运行态可上报 offline。"""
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
    """未跑 run 循环时直接 apply 空点位，也须断连并上报 offline。"""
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
