"""命令总线的入队和应答共享一个总时限。"""

import asyncio

import pytest

from platform_server.apps.collect.services.command_transport import (
    RedisCommandTransport,
)


async def test_a_command_budget_can_expire_before_enqueue_returns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证总超时可在入队返回前提前终止命令调用。

    Args: monkeypatch。
    """
    transport = RedisCommandTransport(url="redis://127.0.0.1:1", block_s=1)

    async def never_returns(_key: str, _value: str) -> int:
        """阻塞等待以模拟入队挂起。

        Args: _key, _value。
        """
        await asyncio.Event().wait()
        raise AssertionError("入队不应在超时后完成")

    monkeypatch.setattr(transport._client, "lpush", never_returns)
    try:
        async with asyncio.timeout(0.5):
            assert (
                await transport.call(
                    {"action": "write"}, request_id="test-req", timeout_s=0.01
                )
                is None
            )
    finally:
        await transport.close()


async def test_wait_for_reply_uses_only_the_remaining_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证等待应答时仅使用入队后剩余的超时预算。

    Args: monkeypatch。
    """
    transport = RedisCommandTransport(url="redis://127.0.0.1:1", block_s=1)
    budgets: list[float] = []

    async def enqueue(_key: str, _value: str) -> int:
        """模拟完成一次异步入队。

        Args: _key, _value。
        """
        await asyncio.sleep(0)
        return 1

    async def wait_reply(_keys: list[str], **options: float) -> None:
        """记录应答等待接收到的超时预算。

        Args: _keys, options。
        """
        budgets.append(options["timeout"])

    monkeypatch.setattr(transport._client, "lpush", enqueue)
    monkeypatch.setattr(transport._client, "blpop", wait_reply)
    try:
        assert (
            await transport.call(
                {"action": "write"}, request_id="test-req", timeout_s=10
            )
            is None
        )
        assert len(budgets) == 1
        assert 0 < budgets[0] < 10
    finally:
        await transport.close()
