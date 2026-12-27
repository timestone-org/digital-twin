"""提供采集服务共享的异步 Redis 客户端构造与异常转换辅助函数。"""

from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError

from lib.errors import DependencyUnavailable


def open_redis(url: str, *, timeout_s: float = 1.0) -> Redis:
    """按连接串与超时参数创建解码文本响应的异步 Redis 客户端。

    Args: url, timeout_s。
    """
    # pyright: ignore 的理由 —— redis-py 的 from_url 形参标成 Unknown
    return Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
        url,
        decode_responses=True,
        socket_timeout=timeout_s,
        socket_connect_timeout=timeout_s,
    )


def resolve_redis_client(
    *,
    url: str | None,
    client: Redis | None,
    timeout_s: float = 1.0,
) -> tuple[Redis, bool]:
    """解析或创建 Redis 客户端，返回客户端实例及是否独占关闭权。

    Args: url, client, timeout_s。
    """
    if client is not None:
        return client, False
    if url is None:
        raise ValueError("url 与 client 必须提供其一")
    return open_redis(url, timeout_s=timeout_s), True


async def run_redis(awaitable: Any, message: str) -> Any:
    """执行异步 Redis 操作并将底层错误转换为依赖不可用异常。

    Args: awaitable, message。
    """
    try:
        return await awaitable
    except RedisError as error:
        raise DependencyUnavailable(
            message, context={"dependency": "redis"}
        ) from error
