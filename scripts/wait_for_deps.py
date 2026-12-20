#!/usr/bin/env python3
"""等待数据库与缓存依赖进入可正常响应请求的状态。"""

from __future__ import annotations

import asyncio
import sys
import time
from collections.abc import Awaitable, Callable

import asyncpg
from redis.asyncio import Redis

TIMEOUT_S = 60.0  # 依赖就绪等待超时时间（秒）
RETRY_INTERVAL_S = 1.0  # 探测失败重试间隔（秒）
REQUIRED_ARGS = 2  # 启动所需最少参数数量


async def _postgres_ready(dsn: str) -> bool:
    """探测数据库连接是否已可接受查询。

    Args: dsn。
    """
    url = dsn.replace("postgresql+asyncpg://", "postgresql://")
    connection = await asyncpg.connect(url, timeout=3)
    try:
        await connection.execute("SELECT 1")
    finally:
        await connection.close()
    return True


async def _redis_ready(url: str) -> bool:
    """探测缓存服务是否已可正常响应。

    Args: url。
    """
    client = Redis.from_url(url, socket_timeout=3)
    try:
        await client.ping()
    finally:
        await client.aclose()
    return True


Probe = Callable[[str], Awaitable[bool]]


async def _await_ready(name: str, probe: Probe, target: str) -> None:
    """轮询探测指定依赖直至就绪或超时退出。

    Args: name, probe, target。
    """
    deadline = time.monotonic() + TIMEOUT_S
    last = ""
    while time.monotonic() < deadline:
        try:
            await probe(target)
        except Exception as error:
            last = f"{type(error).__name__}: {error}"
            await asyncio.sleep(RETRY_INTERVAL_S)
            continue
        sys.stdout.write(f"{name} 就绪\n")
        return
    sys.stderr.write(f"{name} 在 {TIMEOUT_S:.0f}s 内没起来：{last}\n")
    raise SystemExit(1)


async def main() -> None:
    """按参数依次等待各个依赖。"""
    await _await_ready("Postgres", _postgres_ready, sys.argv[1])
    if len(sys.argv) > REQUIRED_ARGS:
        await _await_ready("Redis", _redis_ready, sys.argv[2])


if __name__ == "__main__":
    if len(sys.argv) < REQUIRED_ARGS:
        sys.stderr.write("用法：wait_for_deps.py <postgres-dsn> [redis-url]\n")
        raise SystemExit(2)
    asyncio.run(main())
