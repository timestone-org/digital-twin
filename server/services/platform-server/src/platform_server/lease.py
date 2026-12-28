"""单活角色选主租约契约与实现。"""

from typing import Any, Protocol

from redis.asyncio import Redis
from redis.exceptions import RedisError

from lib.logging import get_logger

_logger = get_logger("platform.lease")

# 租约续约脚本
RENEW_SCRIPT = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0
"""
# 租约释放脚本
RELEASE_SCRIPT = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
end
return 0
"""

MS_PER_S = 1000  # 秒到毫秒换算系数


class Lease(Protocol):
    """单活租约协议。"""

    async def acquire(self) -> bool:
        """尝试获取租约。"""
        ...

    async def renew(self) -> bool:
        """尝试续约当前持有的租约。"""
        ...

    async def release(self) -> None:
        """主动释放当前持有的租约。"""
        ...

    async def close(self) -> None:
        """关闭租约底层连接。"""
        ...


def create_lease_redis(url: str, *, timeout_s: float = 1.0) -> Redis:
    """创建供单活租约使用的异步 Redis 客户端。Args: url, timeout_s。"""
    return Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
        url,
        decode_responses=True,
        socket_timeout=timeout_s,
        socket_connect_timeout=timeout_s,
    )


class RedisLease:
    """基于 Redis 的单活租约实现。"""

    def __init__(
        self,
        *,
        url: str | None = None,
        client: Redis | None = None,
        key: str,
        token: str,
        ttl_s: int,
        timeout_s: float = 1.0,
    ) -> None:
        """初始化租约实例。Args: url, client, key, token, ttl_s, timeout_s。"""
        if client is not None and url is not None:
            raise ValueError("不能同时指定 url 与 client")
        if client is not None:
            self._client: Redis = client
            self._should_close_client = False
        elif url is not None:
            self._client = create_lease_redis(url, timeout_s=timeout_s)
            self._should_close_client = True
        else:
            raise ValueError("必须指定 url 或 client")
        self._key = key
        self._token = token
        self._ttl_s = ttl_s

    async def acquire(self) -> bool:
        """尝试获取租约。"""
        return await self._guarded(
            self._client.set(self._key, self._token, ex=self._ttl_s, nx=True),
            action="acquire",
        )

    async def renew(self) -> bool:
        """尝试续约当前持有的租约。"""
        return await self._guarded(
            self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                RENEW_SCRIPT,
                1,
                self._key,
                self._token,
                self._ttl_s * MS_PER_S,
            ),
            action="renew",
        )

    async def release(self) -> None:
        """主动释放当前持有的租约。"""
        await self._guarded(
            self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                RELEASE_SCRIPT, 1, self._key, self._token
            ),
            action="release",
        )

    async def close(self) -> None:
        """关闭自有底层连接，外部共享连接由调用方统一释放。"""
        if self._should_close_client:
            await self._client.aclose()

    async def _guarded(self, awaitable: Any, *, action: str) -> bool:
        """执行租约操作并在失败时判定为未持有。Args: awaitable, action。"""
        try:
            result: object = await awaitable
        except RedisError as error:
            _logger.error(
                "lease_operation_failed",
                "租约操作失败，按非 leader 处理",
                action=action,
                error_type=type(error).__name__,
            )
            return False
        return bool(result)
