"""提供分布式单活选主租约的获取、续约与释放能力。"""

from typing import Any, Protocol

from redis.asyncio import Redis
from redis.exceptions import RedisError

from lib.logging import get_logger
from lib.utils.ids import uuid7

_logger = get_logger("collect.lease")

# 校验令牌匹配后原子续约脚本
RENEW_SCRIPT = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0
"""
# 校验令牌匹配后原子释放脚本
RELEASE_SCRIPT = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
end
return 0
"""

# 校验当前租约令牌归属脚本
MATCH_SCRIPT = """
if redis.call('get', KEYS[1]) == ARGV[1] then return 1 end
return 0
"""

MS_PER_S = 1000  # 秒到毫秒的换算系数


class Lease(Protocol):
    """定义单活租约的基本操作协议。"""

    async def acquire(self) -> bool:
        """尝试抢占当前租约并返回是否成功。"""
        ...

    async def renew(self) -> bool:
        """为当前持有的租约续期并返回是否成功。"""
        ...

    async def release(self) -> None:
        """主动释放当前持有的租约。"""
        ...

    async def ping(self) -> bool:
        """检测租约后端连通性。"""
        ...

    async def close(self) -> None:
        """关闭租约客户端连接资源。"""
        ...


class RedisLease:
    """提供进程实例持有的分布式租约客户端。"""

    def __init__(
        self,
        *,
        url: str,
        key: str,
        token: str,
        ttl_s: int,
        timeout_s: float = 1.0,
    ) -> None:
        """初始化分布式租约客户端。Args: url, key, token, ttl_s, timeout_s。"""
        # pyright: ignore 的理由 —— redis-py 的 from_url 形参标成 Unknown
        self._client: Redis = (
            Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
                url,
                decode_responses=True,
                socket_timeout=timeout_s,
                socket_connect_timeout=timeout_s,
            )
        )
        self._key = key
        self._instance = token
        self._token: str | None = None
        self._ttl_s = ttl_s

    @property
    def token(self) -> str | None:
        """返回本实例最近取得且未撤销的租约令牌。"""
        return self._token

    @property
    def key(self) -> str:
        """返回租约对应的键名。"""
        return self._key

    async def acquire(self) -> bool:
        """尝试抢占租约并在成功时更新本地令牌。"""
        token = f"{self._instance}:{uuid7()}"
        acquired = await self._guarded(
            self._client.set(self._key, token, ex=self._ttl_s, nx=True),
            action="acquire",
        )
        if acquired:
            self._token = token
        return acquired

    async def renew(self) -> bool:
        """校验归属并续约，失败时清除本地令牌。"""
        if self._token is None:
            return False
        renewed = await self._guarded(
            self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                RENEW_SCRIPT,
                1,
                self._key,
                self._token,
                self._ttl_s * MS_PER_S,
            ),
            action="renew",
        )
        if not renewed:
            self._token = None
        return renewed

    async def release(self) -> None:
        """校验归属并主动释放租约。"""
        token, self._token = self._token, None
        if token is None:
            return
        await self._guarded(
            self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                RELEASE_SCRIPT, 1, self._key, token
            ),
            action="release",
        )

    async def is_current(self, token: str) -> bool:
        """校验指定令牌是否仍为当前有效租约。Args: token。"""
        if token != self._token:
            return False
        return await self._guarded(
            self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                MATCH_SCRIPT, 1, self._key, token
            ),
            action="check",
        )

    async def ping(self) -> bool:
        """执行租约存储连通性自检。"""
        try:
            await self._client.ping()  # pyright: ignore[reportUnknownMemberType]
        except RedisError as error:
            _logger.warning("redis_ping_failed", "Redis 不可达", error=error)
            return False
        return True

    async def close(self) -> None:
        """关闭租约客户端连接资源。"""
        await self._client.aclose()

    async def _guarded(self, awaitable: Any, *, action: str) -> bool:
        """执行租约操作并在后端异常时按非主节点处理。

        Args: awaitable, action。
        """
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
