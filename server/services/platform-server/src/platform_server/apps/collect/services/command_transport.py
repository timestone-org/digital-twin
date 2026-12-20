"""定义采集命令的异步请求应答传输协议与实现。"""

import asyncio
import json
from collections.abc import Mapping, Sequence
from typing import Any, Protocol, cast

from redis.asyncio import Redis
from redis.exceptions import RedisError

from collectwire import (
    BLOCK_SOCKET_MARGIN_S,
    REPLY_PAIR_LENGTH,
    REQUEST_KEY,
    TRACEPARENT_KEY,
    reply_key,
)
from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger

_logger = get_logger("platform.collect.bus")


class CommandTransport(Protocol):
    """采集命令请求与应答的传输协议。"""

    async def call(
        self,
        envelope: Mapping[str, Any],
        *,
        request_id: str,
        timeout_s: float,
    ) -> dict[str, Any] | None:
        """投一条请求并等应答；这一拍内没等到就给 None。

        Args: envelope, request_id, timeout_s。
        """
        ...

    async def close(self) -> None:
        """关闭传输连接并释放资源。"""
        ...


class RedisCommandTransport:
    """基于外部命令队列的异步命令传输实现。"""

    def __init__(self, *, url: str, block_s: float) -> None:
        """按连接配置初始化传输实例。Args: url, block_s。"""
        socket_s = block_s + BLOCK_SOCKET_MARGIN_S
        self._client: Redis = (
            Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
                url,
                decode_responses=True,
                socket_timeout=socket_s,
                socket_connect_timeout=socket_s,
            )
        )

    async def call(
        self,
        envelope: Mapping[str, Any],
        *,
        request_id: str,
        timeout_s: float,
    ) -> dict[str, Any] | None:
        """在指定时限内发送命令并等待应答。

        Args: envelope, request_id, timeout_s。
        """
        stamped = {TRACEPARENT_KEY: current_traceparent(), **dict(envelope)}
        body = json.dumps(stamped, ensure_ascii=False, default=str)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout_s
        try:
            async with asyncio.timeout_at(deadline):
                await self._run(self._client.lpush(REQUEST_KEY, body))
                remaining_s = deadline - loop.time()
                if remaining_s <= 0:
                    return None
                raw = await self._run(
                    self._client.blpop(  # pyright: ignore[reportUnknownMemberType]
                        [reply_key(request_id)], timeout=remaining_s
                    )
                )
        except TimeoutError:
            return None
        return _decode(raw)

    async def close(self) -> None:
        """关闭连接池。"""
        await self._client.aclose()

    async def _run(self, awaitable: Any) -> Any:
        """执行底层传输操作并转换连接异常。Args: awaitable。"""
        try:
            return await awaitable
        except RedisError as error:
            raise DependencyUnavailable(
                "命令总线暂时不可用", context={"dependency": "redis"}
            ) from error


def _decode(raw: object) -> dict[str, Any] | None:
    """解析命令应答载荷；格式无效时返回 None。Args: raw。"""
    if not isinstance(raw, list | tuple):
        return None
    fields = tuple(cast("Sequence[object]", raw))
    if len(fields) < REPLY_PAIR_LENGTH or not isinstance(fields[1], str):
        return None
    try:
        decoded: object = json.loads(fields[1])
    except json.JSONDecodeError:
        _logger.warning(
            "command_reply_undecodable", "应答不是合法 JSON，按无结论处理"
        )
        return None
    if not isinstance(decoded, dict):
        _logger.warning(
            "command_reply_not_object", "应答不是 JSON 对象，按无结论处理"
        )
        return None
    return cast("dict[str, Any]", decoded)
