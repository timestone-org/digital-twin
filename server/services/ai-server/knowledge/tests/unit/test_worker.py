"""验证摄取 worker 的关停编排、消费循环装配与资源关闭顺序契约。"""

import asyncio
from dataclasses import replace
from typing import Any, Self

import pytest

from knowledge_server.app import _hooks
from knowledge_server.apps.knowledge.services.embedding import NullEmbedder
from knowledge_server.apps.knowledge.services.reranking import (
    NullReranker,
    RemoteReranker,
    close_reranker,
)
from knowledge_server.apps.knowledge.services.sources import UploadSource
from knowledge_server.container import (
    WorkerContainer,
    build_container,
    build_worker_container,
)
from knowledge_server.settings import Settings
from knowledge_server.worker import (
    WorkerRuntime,
    build_runtime,
    run_until_stopped,
)


class _Loop:
    """记录运行、停止与排空步骤的模拟消费循环。"""

    def __init__(self) -> None:
        """初始化模拟循环步骤记录与停止事件。"""
        self.steps: list[str] = []
        self._stopped = asyncio.Event()

    async def run(self) -> None:
        """记录启动并等待停止信号。"""
        self.steps.append("run")
        await self._stopped.wait()

    def stop(self) -> None:
        """记录停止并触发停止事件。"""
        self.steps.append("stop")
        self._stopped.set()

    async def drain(self, timeout_s: float) -> None:
        """校验超时参数并记录排空步骤。Args: timeout_s。"""
        assert timeout_s > 0
        self.steps.append("drain")


class _ParallelDrainLoop(_Loop):
    """用于验证多循环并发排空的模拟消费循环。"""

    def __init__(self, reached: asyncio.Event, other: asyncio.Event) -> None:
        """初始化排空同步事件。Args: reached, other。"""
        super().__init__()
        self._reached = reached
        self._other = other

    async def drain(self, timeout_s: float) -> None:
        """等待对端进入排空阶段后再完成排空。Args: timeout_s。"""
        self._reached.set()
        await self._other.wait()
        await super().drain(timeout_s)


class _Closable:
    """记录关闭与释放调用顺序的模拟资源。"""

    def __init__(self, log: list[str], name: str) -> None:
        """绑定资源名称与关闭日志列表。Args: log, name。"""
        self._log = log
        self._name = name

    async def close(self) -> None:
        """记录资源关闭事件。"""
        self._log.append(self._name)

    async def dispose(self) -> None:
        """记录资源释放事件。"""
        self._log.append(self._name)

    def session(self) -> Any:
        """拒绝提供数据库会话。"""
        raise RuntimeError("本用例不探测")


class _NoSession:
    """拒绝进入异步上下文的占位会话对象。"""

    async def __aenter__(self) -> Self:
        """进入上下文时抛出探测不支持异常。"""
        raise RuntimeError("本用例不探测")

    async def __aexit__(self, *_: object) -> None:
        """忽略异常退出并无副作用返回。Args: _。"""
        return None  # noqa: RET501


def _runtime(loops: tuple[_Loop, ...], closed: list[str]) -> WorkerRuntime:
    """构造供关停测试使用的模拟 worker 运行时。Args: loops, closed。"""
    container = WorkerContainer(  # pyright: ignore[reportArgumentType]
        settings=None,
        database=_Closable(closed, "database"),
        cache=_Closable(closed, "cache"),
        objectstore=None,
        stream=_Closable(closed, "stream"),
        sources=(),
        embedder=NullEmbedder(),
        catalog=None,
    )

    async def wait() -> None:
        """模拟等待终止信号并让出调度。"""
        await asyncio.sleep(0)

    return WorkerRuntime(
        consumers=loops,  # pyright: ignore[reportArgumentType]
        container=container,
        wait=wait,
    )


async def test_every_loop_is_stopped_then_drained() -> None:
    """验证消费循环按运行、停止、排空的顺序执行。"""
    loop = _Loop()
    await run_until_stopped(_runtime((loop,), []))
    assert loop.steps == ["run", "stop", "drain"]


async def test_all_stop_before_any_drain() -> None:
    """验证所有消费循环均先执行停止再进入排空阶段。"""
    first, second = _Loop(), _Loop()
    await run_until_stopped(_runtime((first, second), []))
    assert first.steps.index("stop") < second.steps.index("drain")


async def test_all_loops_drain_in_the_same_time_window() -> None:
    """验证多个消费循环可在同一时间窗口内并发排空。"""
    first_reached, second_reached = asyncio.Event(), asyncio.Event()
    first = _ParallelDrainLoop(first_reached, second_reached)
    second = _ParallelDrainLoop(second_reached, first_reached)
    async with asyncio.timeout(1.0):
        await run_until_stopped(_runtime((first, second), []))
    assert first_reached.is_set()
    assert second_reached.is_set()


async def test_resources_close_after_loops_wind_down() -> None:
    """验证外部资源在消费循环排空结束后按既定顺序关闭。"""
    closed: list[str] = []
    loop = _Loop()
    await run_until_stopped(_runtime((loop,), closed))
    assert closed == ["stream", "cache", "database"]
    assert loop.steps[-1] == "drain"


async def test_resources_close_even_with_no_consumers() -> None:
    """验证无消费循环时外部资源仍按既定顺序关闭。"""
    closed: list[str] = []
    await run_until_stopped(_runtime((), closed))
    assert closed == ["stream", "cache", "database"]


def test_consumers_are_an_explicit_tuple(settings: Settings) -> None:
    """验证运行时消费循环由 worker 容器显式装配且包含解析池。Args: settings。"""

    async def wait() -> None:
        """模拟等待终止信号并让出调度。"""
        await asyncio.sleep(0)

    container = build_worker_container(settings)
    assert isinstance(container, WorkerContainer)
    assert container.vector_db is container.database
    assert isinstance(container.external_parsers(), tuple)
    assert [type(one) for one in container.sources] == [UploadSource]
    for api_only in (
        "idempotency",
        "platform",
        "answerer",
        "reranker",
        "responder",
    ):
        assert not hasattr(container, api_only)
    runtime = build_runtime(container, wait)
    assert isinstance(runtime.consumers, tuple)
    assert len(runtime.consumers) == 2
    assert runtime.pool is not None
    runtime.pool.close()


def test_ingest_consumers_are_unique_even_when_instance_is_blank(
    settings: Settings,
) -> None:
    """验证实例标识为空时摄取消费者名称仍保持唯一。Args: settings。"""
    blank = settings.model_copy(update={"app_instance": ""})
    first = replace(_runtime((), []).container, settings=blank)
    second = replace(_runtime((), []).container, settings=blank)

    first_name = first.ingest_group().consumer
    second_name = second.ingest_group().consumer
    assert first_name.startswith("ai-server:")
    assert first_name != second_name


def test_the_api_closes_the_stream_client_on_shutdown(
    settings: Settings,
) -> None:
    """验证接口应用关停钩子按预期顺序关闭队列客户端。Args: settings。"""
    container = build_container(settings)
    hooks = {one.name: one for one in _hooks(container)}
    assert hooks["stream"].shutdown == container.stream.close
    assert (
        hooks["platform"].shutdown_order
        < hooks["stream"].shutdown_order
        < hooks["cache"].shutdown_order
    )


async def test_the_api_and_worker_close_the_reranker_client_on_shutdown(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证停机钩子关闭重排客户端且空重排器关闭保持幂等。

    Args: settings, monkeypatch。
    """
    container = build_container(settings)
    hooks = {one.name: one for one in _hooks(container)}
    assert "reranker-http" in hooks
    assert (
        hooks["embedding-http"].shutdown_order
        < hooks["reranker-http"].shutdown_order
        < hooks["stream"].shutdown_order
    )
    assert isinstance(container.reranker, RemoteReranker)
    closed = 0

    async def record_close() -> None:
        """累计重排客户端关闭调用次数。"""
        nonlocal closed
        closed += 1

    monkeypatch.setattr(container.reranker.adapter, "aclose", record_close)
    shutdown = hooks["reranker-http"].shutdown
    assert shutdown is not None
    await shutdown()
    assert closed == 1
    await close_reranker(NullReranker())
