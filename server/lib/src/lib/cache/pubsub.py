"""提供跨进程即发即弃的消息发布与频道订阅能力。"""

# pyright: reportUnknownMemberType=false, reportUnknownVariableType=false

import json
from collections.abc import AsyncIterator, Sequence
from typing import Any, cast

from redis.asyncio import Redis
from redis.asyncio.client import PubSub as RedisPubSub
from redis.exceptions import RedisError

from lib.errors.base import DependencyUnavailable
from lib.logging.logger import get_logger
from lib.logging.trace import current_traceparent

_logger = get_logger("lib.pubsub")

_POLL_TIMEOUT_S = 1.0  # 单次等待消息的超时秒数

TRACEPARENT_KEY = "traceparent"  # 消息信封中的链路追踪键名


class PubSub:
    """封装单个连接上的消息发布与订阅接口。"""

    def __init__(self, *, url: str, timeout_s: float = 1.0) -> None:
        """初始化发布订阅客户端连接配置。

        Args: url, timeout_s。
        """
        self._client: Redis = Redis.from_url(
            url,
            decode_responses=True,
            socket_timeout=timeout_s,
            socket_connect_timeout=timeout_s,
        )

    async def publish(self, channel: str, payload: dict[str, Any]) -> int:
        """向指定频道发布消息并返回当前接收到的订阅者数量。

        Args: channel, payload。
        """
        envelope = {TRACEPARENT_KEY: current_traceparent(), **payload}
        try:
            sent = await self._client.publish(channel, json.dumps(envelope))
            return int(sent)
        except RedisError as error:
            raise DependencyUnavailable(
                "缓存服务暂时不可用",
                context={"dependency": "redis"},
            ) from error

    async def listen(
        self, channels: Sequence[str]
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        """订阅指定频道集合并逐条产出合法消息。

        Args: channels。
        """
        pubsub = self._open()
        try:
            await pubsub.subscribe(*channels)
            while True:
                message = await self._next(pubsub)
                if message is None:
                    continue
                decoded = _decode(message)
                if decoded is not None:
                    yield decoded
        except RedisError as error:
            raise DependencyUnavailable(
                "缓存服务暂时不可用",
                context={"dependency": "redis"},
            ) from error
        finally:
            await pubsub.aclose()

    def _open(self) -> RedisPubSub:
        """打开底层频道订阅句柄。"""
        handle: RedisPubSub = self._client.pubsub()
        return handle

    @staticmethod
    async def _next(pubsub: RedisPubSub) -> object:
        """等待并返回下一条订阅消息。

        Args: pubsub。
        """
        message: object = await pubsub.get_message(
            ignore_subscribe_messages=True, timeout=_POLL_TIMEOUT_S
        )
        return message

    async def close(self) -> None:
        """关闭发布订阅客户端并释放连接资源。"""
        await self._client.aclose()


def _decode(message: object) -> tuple[str, dict[str, Any]] | None:
    """将底层消息对象解析为频道与载荷字典。

    Args: message。
    """
    if not isinstance(message, dict):
        return None
    fields = cast("dict[str, object]", message)
    channel = fields.get("channel")
    raw = fields.get("data")
    if not isinstance(channel, str) or not isinstance(raw, str):
        return None
    try:
        decoded = cast("object", json.loads(raw))
    except json.JSONDecodeError:
        _logger.warning(
            "pubsub_payload_undecodable", "载荷不是合法 JSON，已跳过"
        )
        return None
    if not isinstance(decoded, dict):
        _logger.warning(
            "pubsub_payload_not_object", "载荷不是 JSON 对象，已跳过"
        )
        return None
    return channel, cast("dict[str, Any]", decoded)
