"""在隔离 Redis 队列和进程内假设备上验证写值的幂等保护。"""

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, replace
from typing import Any
from uuid import uuid4

import httpx
import pytest
from conftest import AppContext, CollectFakes
from fastapi import FastAPI
from redis.asyncio import Redis

from collectwire import ACTION_WRITE, reply_key
from integration.collect_helpers import POINTS, create_points, create_source
from lib.cache import Cache
from lib.errors import DependencyUnavailable
from lib.idempotency import RESULT_TTL_S, IdempotencyStore
from platform_server.apps.collect.services import command_transport
from platform_server.apps.collect.services.command_transport import (
    RedisCommandTransport,
)

pytestmark = pytest.mark.requires_postgres
KEY = {"Idempotency-Key": "same-operation"}  # 测试固定幂等键请求头
VALUE = {"value": 31.25}  # 测试写入的目标点位值


class _WriteCache(Cache):
    """真正的 Redis 占位，可单独令更新占位或缓存回执失败。"""

    should_fail_result = False
    should_fail_renew = False

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """按开关模拟结果缓存写入失败或透传。Args: key, value, ttl_s。"""
        if self.should_fail_result:
            raise DependencyUnavailable("QA 回执缓存不可用")
        await super().set_json(key, value, ttl_s=ttl_s)

    async def renew_if_owner(
        self,
        key: str,
        value: str,
        *,
        ttl_s: int,
        replacement: str | None = None,
    ) -> bool:
        """按开关模拟占位续期失败或透传。

        Args: key, value, ttl_s, replacement。
        """
        if self.should_fail_renew:
            raise DependencyUnavailable("QA 无法更新占位")
        return await super().renew_if_owner(
            key, value, ttl_s=ttl_s, replacement=replacement
        )


@dataclass
class _WriteRig:
    """一条测试专属 Redis 队列和一个可写的假设备输入。"""

    client: Redis
    queue: str
    path: str
    cache: _WriteCache
    namespace: str
    command_timeout_s: float = 0.1

    async def receive(self, *, should_confirm: bool = False) -> object:
        """假设备接受一条写值，可选择返回回执。Args: should_confirm。"""
        message = await self.client.blpop(self.queue, timeout=2)
        assert message
        command: dict[str, Any] = json.loads(message[1])
        assert command["action"] == ACTION_WRITE
        if should_confirm:
            key = reply_key(command["request_id"])
            await self.client.lpush(
                key, json.dumps({"status": "ok", "data": {}})
            )
            await self.client.expire(key, 30)
        return command["value"]

    async def reservation_ttl(self) -> int:
        """读取当前唯一幂等占位的剩余有效期秒数。"""
        keys = [
            key
            async for key in self.client.scan_iter(
                f"{self.namespace}:idem:claim:*"
            )
        ]
        assert len(keys) == 1
        return await self.client.ttl(keys[0])


@pytest.fixture
async def rig(
    app_context: AppContext,
    collect_fakes: CollectFakes,
    redis_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[_WriteRig]:
    """提供隔离的幂等占位与写命令队列夹具。

    Args: app_context, collect_fakes, redis_url, monkeypatch。
    """
    source = await create_source(app_context.client)
    points = await create_points(app_context.client, source["id"])
    path = f"{POINTS}/{points['items'][0]['id']}:write"
    namespace = f"qa:collect-write:{uuid4()}"
    queue = f"{namespace}:queue"
    monkeypatch.setattr(command_transport, "REQUEST_KEY", queue)
    redis_transport = RedisCommandTransport(url=redis_url, block_s=1)
    cache = _WriteCache(url=redis_url)
    transport = app_context.client._transport
    assert isinstance(transport, httpx.ASGITransport)
    application = transport.app
    assert isinstance(application, FastAPI)
    application.state.container = replace(
        application.state.container,
        idempotency=IdempotencyStore(cache=cache, namespace=namespace),
    )
    async with Redis.from_url(redis_url, decode_responses=True) as client:
        built = _WriteRig(client, queue, path, cache, namespace)

        async def send(
            envelope: Mapping[str, Any], *, request_id: str, timeout_s: float
        ) -> dict[str, Any] | None:
            """经隔离命令队列发送写值请求并应用测试超时。

            Args: envelope, request_id, timeout_s。
            """
            return await redis_transport.call(
                envelope,
                request_id=request_id,
                timeout_s=min(timeout_s, built.command_timeout_s),
            )

        monkeypatch.setattr(collect_fakes.bus, "call", send)
        try:
            yield built
        finally:
            keys = [key async for key in client.scan_iter(f"{namespace}:*")]
            if keys:
                await client.delete(*keys)
            await redis_transport.close()
            await cache.close()


async def test_same_key_after_lost_reply_never_enters_the_queue_again(
    app_client: httpx.AsyncClient, rig: _WriteRig
) -> None:
    """验证回执丢失后重放相同幂等键不会重复入队。Args: app_client, rig。"""
    device = asyncio.create_task(rig.receive())
    try:
        first = await app_client.post(rig.path, json=VALUE, headers=KEY)
        assert await device == VALUE["value"]
        repeated = await app_client.post(rig.path, json=VALUE, headers=KEY)
        assert (first.status_code, repeated.status_code) == (503, 409)
        assert await rig.client.llen(rig.queue) == 0
    finally:
        device.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await device


async def test_cancelled_request_keeps_full_window_after_enqueue(
    app_client: httpx.AsyncClient, rig: _WriteRig
) -> None:
    """验证命令入队后请求取消仍保留完整幂等保护窗口。Args: app_client, rig。"""
    rig.command_timeout_s = 2
    waiting = asyncio.create_task(
        app_client.post(rig.path, json=VALUE, headers=KEY)
    )
    try:
        assert await rig.receive() == VALUE["value"]
        assert await rig.reservation_ttl() >= RESULT_TTL_S - 60
        waiting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting
        assert await rig.reservation_ttl() >= RESULT_TTL_S - 60
        repeated = await app_client.post(rig.path, json=VALUE, headers=KEY)
        assert repeated.status_code == 409
        assert "未确认" in repeated.json()["message"]
        assert await rig.client.llen(rig.queue) == 0
    finally:
        waiting.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiting


@pytest.mark.parametrize("should_confirm", [True, False], ids=["result", "cas"])
async def test_cache_write_failure_preserves_protection_window(
    app_client: httpx.AsyncClient, rig: _WriteRig, should_confirm: bool
) -> None:
    """验证缓存写入或续期失败时仍保留幂等保护窗口。

    Args: app_client, rig, should_confirm。
    """
    rig.cache.should_fail_result = should_confirm
    rig.cache.should_fail_renew = not should_confirm
    device = asyncio.create_task(rig.receive(should_confirm=should_confirm))
    try:
        first = await app_client.post(rig.path, json=VALUE, headers=KEY)
        assert await device == VALUE["value"]
        assert first.status_code == (200 if should_confirm else 503)
        assert await rig.reservation_ttl() >= RESULT_TTL_S - 60
        repeated = await app_client.post(rig.path, json=VALUE, headers=KEY)
        assert repeated.status_code == 409
        assert await rig.client.llen(rig.queue) == 0
    finally:
        device.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await device
