"""提供采集侧命令总线的一问一答消息传输能力。"""

import json
from asyncio import get_running_loop, sleep
from collections.abc import Mapping
from typing import Any, Protocol, cast

from redis.asyncio import Redis
from redis.exceptions import RedisError

from collector_server.lease import RedisLease
from collector_server.stream import replace_surrogates, sanitize_json_value
from collectwire import REQUEST_KEY, TRACEPARENT_KEY, reply_key
from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger

_logger = get_logger("collect.commands")

POLL_INTERVAL_S = 0.1  # 命令拉取轮询间隔（秒）
# 原子校验租约并弹出待处理请求脚本
_TAKE_SCRIPT = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('RPOP', KEYS[2])
end
return false
"""


class CommandTransport(Protocol):
    """定义命令总线消息接收、应答与关闭协议。"""

    async def take(self, *, block_s: float) -> dict[str, Any] | None:
        """在等待时长内获取一条待处理请求。Args: block_s。"""
        ...

    async def reply(
        self, request_id: str, payload: Mapping[str, Any], *, ttl_s: int
    ) -> None:
        """发送请求应答并设置过期时间。Args: request_id, payload, ttl_s。"""
        ...

    async def close(self) -> None:
        """关闭传输资源并释放连接。"""
        ...


class RedisCommandTransport:
    """提供命令总线的远程队列传输实现。"""

    def __init__(
        self, *, url: str, lease: RedisLease, timeout_s: float
    ) -> None:
        """初始化命令总线传输客户端。Args: url, lease, timeout_s。"""
        # pyright: ignore 的理由 —— redis-py 的 from_url 形参标成 Unknown
        self._client: Redis = (
            Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
                url,
                decode_responses=True,
                socket_timeout=timeout_s,
                socket_connect_timeout=timeout_s,
            )
        )
        self._lease = lease

    async def take(self, *, block_s: float) -> dict[str, Any] | None:
        """在等待预算内拉取一条由当前租约持有的命令请求。Args: block_s。"""
        loop = get_running_loop()
        deadline = loop.time() + block_s
        token = self._lease.token
        if token is None:
            await sleep(block_s)
            return None
        while token == self._lease.token and loop.time() < deadline:
            raw: object = await self._run(
                self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                    _TAKE_SCRIPT, 2, self._lease.key, REQUEST_KEY, token
                )
            )
            if raw is not None:
                return _decode(raw)
            remaining_s = deadline - loop.time()
            if remaining_s <= 0:
                break
            await sleep(min(POLL_INTERVAL_S, remaining_s))
        return None

    async def reply(
        self, request_id: str, payload: Mapping[str, Any], *, ttl_s: int
    ) -> None:
        """回传带链路上下文与存活期的命令应答。

        Args: request_id, payload, ttl_s。
        """
        key = reply_key(request_id)
        envelope = _sanitize_payload(
            {**payload, TRACEPARENT_KEY: current_traceparent()}
        )
        body = replace_surrogates(
            json.dumps(
                envelope, ensure_ascii=False, default=str, allow_nan=False
            )
        )
        pipeline = self._client.pipeline()
        pipeline.lpush(key, body)
        pipeline.expire(key, ttl_s)
        await self._run(pipeline.execute())

    async def close(self) -> None:
        """关闭命令总线连接资源。"""
        await self._client.aclose()

    @staticmethod
    async def _run(awaitable: Any) -> Any:
        """执行底层传输操作并统一转换依赖不可用异常。Args: awaitable。"""
        try:
            return await awaitable
        except RedisError as error:
            raise DependencyUnavailable(
                "命令总线暂时不可用", context={"dependency": "redis"}
            ) from error


def _sanitize_payload(value: object) -> object:
    """递归净化应答载荷中的异常字符与非有限数值。Args: value。"""
    if isinstance(value, Mapping):
        return {
            replace_surrogates(str(key)): _sanitize_payload(item)
            for key, item in cast("Mapping[object, object]", value).items()
        }
    if isinstance(value, (list, tuple)):
        return [
            _sanitize_payload(item)
            for item in cast("list[object] | tuple[object, ...]", value)
        ]
    return sanitize_json_value(value)


def _decode(raw: object) -> dict[str, Any] | None:
    """将原始消息载荷解码为命令请求对象。Args: raw。"""
    if not isinstance(raw, str):
        return None
    try:
        decoded: object = json.loads(raw)
    except json.JSONDecodeError:
        _logger.warning(
            "command_payload_undecodable", "请求不是合法 JSON，已跳过"
        )
        return None
    if not isinstance(decoded, dict):
        _logger.warning(
            "command_payload_not_object", "请求不是 JSON 对象，已跳过"
        )
        return None
    return cast("dict[str, Any]", decoded)
