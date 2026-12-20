"""验证 Redis 命令传输面的请求队列、应答键、链路上下文与异常映射。"""

import asyncio
import json
from typing import Any, cast

import pytest
from redis.exceptions import RedisError

from collectwire import REQUEST_KEY, reply_key
from lib.errors import DependencyUnavailable
from platform_server.apps.collect.services.command_transport import (
    RedisCommandTransport,
)

REQUEST_ID = "req-1"  # 测试请求 ID


class FakeRedisClient:
    """只认 lpush / blpop / aclose 三件事的驱动替身。"""

    def __init__(self, *, reply: str | None) -> None:
        """初始化 Redis 客户端替身。

        Args: reply。
        """
        self.pushed: list[tuple[str, str]] = []
        self.popped: list[tuple[list[str], float]] = []
        self.closed = False
        self._reply = reply
        self.failure: Exception | None = None

    async def lpush(self, key: str, body: str) -> int:
        """记录入队请求或按配置抛出异常。

        Args: key, body。
        """
        if self.failure is not None:
            raise self.failure
        self.pushed.append((key, body))
        return 1

    async def blpop(
        self, keys: list[str], **options: float
    ) -> tuple[str, str] | None:
        """记录应答键与超时预算并返回预置应答。

        Args: keys, options。
        """
        self.popped.append((keys, options["timeout"]))
        if self._reply is None:
            return None
        return (keys[0], self._reply)

    async def aclose(self) -> None:
        """标记替身客户端已关闭。"""
        self.closed = True


def build_transport(
    *, reply: str | None
) -> tuple[RedisCommandTransport, FakeRedisClient]:
    """构造挂载替身客户端的命令传输面。

    Args: reply。
    """
    transport = RedisCommandTransport(
        url="redis://127.0.0.1:6379/0", block_s=10.0
    )
    client = FakeRedisClient(reply=reply)
    transport._client = cast(Any, client)
    return transport, client


async def test_the_request_lands_on_the_shared_queue() -> None:
    """验证请求信封写入约定的共享请求队列。"""
    transport, client = build_transport(reply='{"status": "ok", "data": {}}')
    await transport.call(
        {"action": "browse"}, request_id=REQUEST_ID, timeout_s=10.0
    )
    key, body = client.pushed[0]
    assert key == REQUEST_KEY
    assert json.loads(body)["action"] == "browse"


async def test_the_wire_stamps_a_traceparent_when_the_caller_omits_it() -> None:
    """验证调用方未传 traceparent 时传输面自动补充链路头。"""
    transport, client = build_transport(reply='{"status": "ok", "data": {}}')
    await transport.call(
        {"action": "browse"}, request_id=REQUEST_ID, timeout_s=10.0
    )
    envelope = json.loads(client.pushed[0][1])
    assert envelope["traceparent"].startswith("00-")


async def test_a_caller_supplied_traceparent_wins() -> None:
    """验证调用方显式传入的 traceparent 被原样保留。"""
    transport, client = build_transport(reply='{"status": "ok", "data": {}}')
    given = "00-" + "a" * 32 + "-" + "b" * 16 + "-01"
    await transport.call(
        {"action": "browse", "traceparent": given},
        request_id=REQUEST_ID,
        timeout_s=10.0,
    )
    assert json.loads(client.pushed[0][1])["traceparent"] == given


async def test_reply_uses_per_request_key_and_remaining_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证应答读取使用请求专属键及扣减入队耗时后的剩余预算。

    Args: monkeypatch。
    """
    transport, client = build_transport(reply='{"status": "ok", "data": {}}')
    now_s = 100.0
    lpush = client.lpush

    async def push_after_latency(key: str, body: str) -> int:
        """执行入队并推进模拟时钟以模拟网络耗时。

        Args: key, body。
        """
        nonlocal now_s
        written = await lpush(key, body)
        now_s += 0.5
        return written

    with monkeypatch.context() as clock:
        clock.setattr(asyncio.get_running_loop(), "time", lambda: now_s)
        clock.setattr(client, "lpush", push_after_latency)
        await transport.call({}, request_id=REQUEST_ID, timeout_s=7.5)

    keys, remaining_s = client.popped[0]
    assert keys == [reply_key(REQUEST_ID)]
    assert remaining_s == 7.0


async def test_a_well_formed_reply_reaches_the_caller() -> None:
    """验证合法应答被解码后返回给调用方。"""
    transport, _client = build_transport(
        reply='{"status": "ok", "data": {"items": []}}'
    )
    reply = await transport.call({}, request_id=REQUEST_ID, timeout_s=1.0)
    assert reply == {"status": "ok", "data": {"items": []}}


async def test_a_blocking_timeout_reads_back_as_no_reply() -> None:
    """验证阻塞读取超时返回空。"""
    transport, _client = build_transport(reply=None)
    assert (
        await transport.call({}, request_id=REQUEST_ID, timeout_s=1.0) is None
    )


async def test_a_driver_error_becomes_a_dependency_error() -> None:
    """验证底层驱动异常收敛为依赖不可用异常。"""
    transport, client = build_transport(reply=None)
    client.failure = RedisError("connection reset")
    with pytest.raises(DependencyUnavailable):
        await transport.call({}, request_id=REQUEST_ID, timeout_s=1.0)


async def test_closing_releases_the_connection_pool() -> None:
    """验证关闭传输面会释放底层客户端资源。"""
    transport, client = build_transport(reply=None)
    await transport.close()
    assert client.closed is True
