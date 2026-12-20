"""验证发布订阅客户端的跨连接消息送达、无人订阅行为与故障异常契约。"""

import asyncio
from collections.abc import AsyncIterator

import pytest

from lib.cache import PubSub
from lib.cache.pubsub import TRACEPARENT_KEY
from lib.errors.base import DependencyUnavailable

CHANNEL = "lib.test.fanout"  # 测试用广播频道名
SUBSCRIBE_GRACE_S = 0.3  # 等待订阅建立的宽限秒数
RECEIVE_TIMEOUT_S = 3.0  # 等待接收消息的超时秒数
UNREACHABLE_REDIS_URL = "redis://127.0.0.1:1/0"  # 模拟不可达服务的地址


@pytest.fixture
async def listener(redis_url: str) -> AsyncIterator[PubSub]:
    """提供用于接收消息的发布订阅客户端。

    Args: redis_url。
    """
    handle = PubSub(url=redis_url, timeout_s=2.0)
    yield handle
    await handle.close()


@pytest.fixture
async def sender(redis_url: str) -> AsyncIterator[PubSub]:
    """提供用于发送消息的发布订阅客户端。

    Args: redis_url。
    """
    handle = PubSub(url=redis_url, timeout_s=2.0)
    yield handle
    await handle.close()


async def test_a_message_reaches_a_listener_on_another_connection(
    listener: PubSub, sender: PubSub
) -> None:
    """验证发布的消息能跨连接送达订阅方且信封包含链路追踪头。

    Args: listener, sender。
    """
    received: list[dict[str, object]] = []

    async def collect() -> None:
        """监听目标频道并收集首条收到的消息载荷。"""
        async for _channel, payload in listener.listen([CHANNEL]):
            received.append(payload)
            return

    task = asyncio.create_task(collect())
    try:
        await asyncio.sleep(SUBSCRIBE_GRACE_S)
        await sender.publish(CHANNEL, {"topic": "opcua:1", "seq": 7})
        await asyncio.wait_for(task, timeout=RECEIVE_TIMEOUT_S)
    finally:
        task.cancel()
    assert len(received) == 1
    envelope = received[0]
    assert envelope["topic"] == "opcua:1"
    assert envelope["seq"] == 7
    assert TRACEPARENT_KEY in envelope


async def test_publish_returns_zero_when_nobody_listens(
    sender: PubSub,
) -> None:
    """验证无订阅方时发布操作返回零且不视为错误。

    Args: sender。
    """
    assert await sender.publish("lib.test.nobody", {"a": 1}) == 0


async def test_publishing_when_redis_is_down_reports_the_dependency() -> None:
    """验证服务不可达时发布操作抛出依赖不可用异常。"""
    sender = PubSub(url=UNREACHABLE_REDIS_URL, timeout_s=0.2)
    with pytest.raises(DependencyUnavailable):
        await sender.publish(CHANNEL, {"a": 1})
    await sender.close()


async def test_listening_when_redis_is_down_reports_the_dependency() -> None:
    """验证服务不可达时监听操作抛出依赖不可用异常。"""
    listener = PubSub(url=UNREACHABLE_REDIS_URL, timeout_s=0.2)

    async def take_one() -> None:
        """尝试从目标频道读取首条消息。"""
        async for _channel, _payload in listener.listen([CHANNEL]):
            break

    with pytest.raises(DependencyUnavailable):
        await take_one()
    await listener.close()
