"""验证 HTTP 服务在停机摘流窗口内公布未就绪并妥善处理在途请求与关停超时。"""

import asyncio
import os
import signal
import socket
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import APIRouter, FastAPI

from lib.config import HttpAppSettings
from lib.lifespan import LifespanHook, LifespanRunner
from lib.web import ReadinessProbe, Runtime, create_app
from lib.web.server import HttpServer


def app_for(events: dict[str, asyncio.Event], budget: float) -> FastAPI:
    """构造带可控制请求、就绪探针与停机钩子的测试应用。

    Args: events, budget。
    """
    router = APIRouter()

    async def work() -> dict[str, bool]:
        """阻塞等待释放事件后返回完成状态。"""
        events["work"].set()
        try:
            await events["release"].wait()
            return {"completed": True}
        finally:
            events["leave"].set()

    async def probe() -> bool:
        """通知探针已进入并等待释放事件。"""
        events["probe"].set()
        await events["probe_release"].wait()
        return True

    async def stopped() -> None:
        """标记停机钩子已执行。"""
        events["stop"].set()

    router.add_api_route("/work", work)
    return create_app(
        title="transfer",
        prefix="/probe",
        routers=[router],
        runtime=Runtime(
            readiness_probes=(ReadinessProbe("local", probe),),
            lifespan_hooks=(LifespanHook(name="observer", shutdown=stopped),),
            drain_timeout_s=budget,
        ),
    )


@asynccontextmanager
async def running_server(
    budget: float = 1.0, withdrawal: float = 0.3
) -> AsyncIterator[
    tuple[HttpServer, httpx.AsyncClient, dict[str, asyncio.Event]]
]:
    """启动绑定随机端口的测试 HTTP 服务器并提供客户端与协调事件。

    Args: budget, withdrawal。
    """
    events = {
        key: asyncio.Event()
        for key in (
            "work",
            "leave",
            "release",
            "stop",
            "probe",
            "probe_release",
        )
    }
    app = app_for(events, budget)
    config = HttpAppSettings(
        app_http_host="127.0.0.1",
        app_http_port=0,
        app_drain_timeout_s=budget,
        app_readiness_withdraw_s=withdrawal,
    )
    server = HttpServer(app, config)
    server.config.load()
    server.lifespan = server.config.lifespan_class(server.config)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        await server.startup(sockets=[listener])
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        async with httpx.AsyncClient(
            base_url=origin, timeout=4, trust_env=False
        ) as client:
            try:
                yield server, client, events
            finally:
                events["probe_release"].set()
                events["release"].set()
                if not server.should_exit:
                    await server.shutdown()


async def test_withdrawal_is_visible_while_an_existing_request_completes() -> (
    None
):
    """验证摘流期间就绪探针返回未就绪且在途请求仍可正常完成。"""
    async with running_server() as (server, client, events):
        events["probe_release"].set()
        assert (await client.get("/probe/ready")).status_code == 200
        pending = asyncio.create_task(client.get("/work"))
        await asyncio.wait_for(events["work"].wait(), 3)
        server.handle_exit(signal.SIGTERM, None)
        shutdown = asyncio.create_task(server.shutdown())
        try:
            rejected = await client.get("/probe/ready")
            assert rejected.status_code == 503
            assert rejected.json()["reason"] == "shutting_down"
            assert (await client.get("/probe/health")).status_code == 200
            assert not events["stop"].is_set()
            events["release"].set()
            assert (await pending).json() == {"completed": True}
        finally:
            events["release"].set()
            await asyncio.gather(pending, shutdown)
        assert events["stop"].is_set()


async def test_readiness_rechecks_its_gate_after_an_inflight_probe() -> None:
    """验证在途就绪探针返回前会再次检查就绪门控状态。"""
    async with running_server() as (server, client, events):
        checking = asyncio.create_task(client.get("/probe/ready"))
        await asyncio.wait_for(events["probe"].wait(), 3)
        server.handle_exit(signal.SIGTERM, None)
        events["probe_release"].set()
        try:
            assert (await checking).status_code == 503
        finally:
            await server.shutdown()


async def test_timed_out_request_releases_the_listener_and_runs_teardown() -> (
    None
):
    """验证请求超时后监听器释放且停机清理钩子照常执行。"""
    async with running_server(0.25, 0.15) as (server, client, events):
        pending = asyncio.create_task(client.get("/work"))
        await asyncio.wait_for(events["work"].wait(), 3)
        server.handle_exit(signal.SIGTERM, None)
        await asyncio.wait_for(server.shutdown(), 2)
        await asyncio.wait_for(events["leave"].wait(), 2)
        assert events["stop"].is_set()
        reply = await asyncio.gather(pending, return_exceptions=True)
        if isinstance(reply[0], httpx.Response):
            assert reply[0].status_code >= 500
        else:
            assert isinstance(reply[0], httpx.TransportError)


async def test_repeated_term_keeps_the_window_and_interrupt_forces_exit() -> (
    None
):
    """验证重复 SIGTERM 保留摘流窗口而 SIGINT 触发强制退出。"""
    async with running_server(withdrawal=30) as (server, client, events):
        server.handle_exit(signal.SIGTERM, None)
        shutdown = asyncio.create_task(server.shutdown())
        server.handle_exit(signal.SIGTERM, None)
        assert not server.force_exit
        assert (await client.get("/probe/ready")).status_code == 503
        server.handle_exit(signal.SIGINT, None)
        await asyncio.wait_for(shutdown, 2)
        assert server.force_exit
        assert not events["stop"].is_set()


async def test_signal_during_startup_cannot_reopen_the_gate() -> None:
    """验证启动期间收到终止信号后启动完成不会重新打开就绪门控。"""
    entered, complete = asyncio.Event(), asyncio.Event()

    async def start() -> None:
        """阻塞等待完成事件以模拟慢启动钩子。"""
        entered.set()
        await complete.wait()

    app = create_app(
        title="starting",
        prefix="/probe",
        runtime=Runtime(lifespan_hooks=(LifespanHook("slow", startup=start),)),
    )
    server = HttpServer(app, HttpAppSettings(app_readiness_withdraw_s=0.2))
    runner = app.state.lifespan_runner
    assert isinstance(runner, LifespanRunner)
    first = asyncio.create_task(runner.startup())
    await entered.wait()
    server.handle_exit(signal.SIGTERM, None)
    complete.set()
    await first
    assert not runner.gate.is_ready
    assert runner.gate.reason == "shutting_down"
    await runner.shutdown()
    await runner.startup()
    assert runner.gate.is_ready
    await runner.shutdown()


async def test_timed_out_http_drain_preserves_async_teardown_floor() -> None:
    """验证在途请求耗尽排空预算后异步收尾清理钩子仍能完成。"""
    completed: list[str] = []
    entered = asyncio.Event()

    async def flush_archive() -> None:
        """记录首个异步收尾钩子执行完成。"""
        await asyncio.sleep(0.01)
        completed.append("archive")

    async def release_lease() -> None:
        """记录第二个异步收尾钩子执行完成。"""
        await asyncio.sleep(0.01)
        completed.append("lease")

    router = APIRouter()

    async def stall() -> dict[str, bool]:
        """持续挂起以耗尽排空预算。"""
        entered.set()
        await asyncio.Event().wait()
        return {"ok": True}

    router.add_api_route("/stall", stall)
    budget = 0.08
    app = create_app(
        title="drain-floor",
        prefix="/probe",
        routers=[router],
        runtime=Runtime(
            lifespan_hooks=(
                LifespanHook(
                    name="archive", shutdown=flush_archive, shutdown_order=10
                ),
                LifespanHook(
                    name="lease", shutdown=release_lease, shutdown_order=20
                ),
            ),
            drain_timeout_s=budget,
        ),
    )
    server = HttpServer(
        app,
        HttpAppSettings(
            app_http_host="127.0.0.1",
            app_http_port=0,
            app_drain_timeout_s=budget,
            app_readiness_withdraw_s=0.02,
        ),
    )
    server.config.load()
    server.lifespan = server.config.lifespan_class(server.config)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        await server.startup(sockets=[listener])
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        async with httpx.AsyncClient(
            base_url=origin, timeout=4, trust_env=False
        ) as client:
            pending = asyncio.create_task(client.get("/stall"))
            await asyncio.wait_for(entered.wait(), 3)
            server.handle_exit(signal.SIGTERM, None)
            await asyncio.wait_for(server.shutdown(), 2)
            await asyncio.gather(pending, return_exceptions=True)
    assert completed == ["archive", "lease"]


async def test_resource_hooks_only_receive_what_remains_of_http_drain() -> None:
    """验证资源收尾钩子仅获得共享排空预算的剩余时间。"""
    opened, closed = asyncio.Event(), asyncio.Event()

    async def pending() -> None:
        """持续挂起以消耗剩余排空时间。"""
        opened.set()
        await asyncio.Event().wait()

    async def last() -> None:
        """在保底时间内完成并记录状态。"""
        await asyncio.sleep(0.005)
        closed.set()

    runner = LifespanRunner(
        (
            LifespanHook("first", shutdown=pending),
            LifespanHook("last", shutdown=last),
        ),
        drain_timeout_s=20,
        drain_floor_s=0.02,
    )
    loop = asyncio.get_running_loop()
    runner.shutdown_deadline_s = loop.time() + 0.02
    await asyncio.wait_for(runner.shutdown(), 0.5)
    assert opened.is_set()
    assert closed.is_set()


def test_withdrawal_uses_two_seconds_by_default() -> None:
    """验证默认就绪摘流窗口为两秒。"""
    assert HttpAppSettings().app_readiness_withdraw_s == 2.0


def test_second_sigint_wakes_idle_stdlib_event_loop() -> None:
    """验证空闲等待摘流窗口时第二次 SIGINT 可立即唤醒停机。"""
    withdrawal_s = 3.0
    max_wakeup_s = 1.0

    async def exercise() -> tuple[float, bool]:
        """启动服务器并发送两次 SIGINT 以测量停机唤醒耗时。"""
        app = create_app(title="sig-wake", prefix="/probe", runtime=Runtime())
        server = HttpServer(
            app,
            HttpAppSettings(
                app_http_host="127.0.0.1",
                app_http_port=0,
                app_readiness_withdraw_s=withdrawal_s,
            ),
        )
        server.config.load()
        server.lifespan = server.config.lifespan_class(server.config)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            await server.startup(sockets=[listener])
            previous = signal.signal(signal.SIGINT, server.handle_exit)
            try:
                os.kill(os.getpid(), signal.SIGINT)
                started = time.monotonic()
                timer = threading.Timer(
                    0.08, os.kill, args=(os.getpid(), signal.SIGINT)
                )
                timer.start()
                try:
                    await server.shutdown()
                finally:
                    timer.cancel()
                elapsed = time.monotonic() - started
                return elapsed, server.force_exit
            finally:
                signal.signal(signal.SIGINT, previous)
                if not server.lifespan.should_exit:
                    await server.lifespan.shutdown()

    with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
        elapsed, forced = runner.run(exercise())

    assert forced is True
    assert elapsed < max_wakeup_s


def test_force_exit_before_startup_sets_event_directly() -> None:
    """验证启动前连收两次 SIGINT 时可直接置位强制退出标志。"""
    app = create_app(title="pre-start", prefix="/probe", runtime=Runtime())
    server = HttpServer(app, HttpAppSettings(app_readiness_withdraw_s=1.0))
    server.handle_exit(signal.SIGINT, None)
    server.handle_exit(signal.SIGINT, None)
    assert server.force_exit is True
    assert server._force.is_set() is True
