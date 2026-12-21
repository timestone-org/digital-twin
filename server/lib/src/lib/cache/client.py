"""提供带统一超时与异常转换的异步键值缓存客户端。"""

import json
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError

from lib.errors.base import DependencyUnavailable
from lib.logging.logger import get_logger

_logger = get_logger("lib.cache")

# 仅持有者匹配时续期并可选替换值
_RENEW_SCRIPT = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    if ARGV[3] then
        redis.call('set', KEYS[1], ARGV[3], 'EX', ARGV[2])
        return 1
    end
    return redis.call('expire', KEYS[1], ARGV[2])
end
return 0
"""
# 仅持有者匹配时删除键及关联键
_DELETE_SCRIPT = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', unpack(KEYS))
end
return 0
"""


class Cache:
    """封装单个缓存连接池的异步访问接口。"""

    def __init__(self, *, url: str, timeout_s: float = 1.0) -> None:
        """初始化缓存客户端连接配置。

        Args: url, timeout_s。
        """
        self._client: Redis = (
            Redis.from_url(  # pyright: ignore[reportUnknownMemberType]  # 未标注
                url,
                decode_responses=True,
                socket_timeout=timeout_s,
                socket_connect_timeout=timeout_s,
            )
        )

    async def ping(self) -> bool:
        """检测缓存服务连通性并返回是否可达。"""
        try:
            await self._client.ping()  # pyright: ignore[reportUnknownMemberType]
        except RedisError as error:
            _logger.warning("redis_ping_failed", "Redis 不可达", error=error)
            return False
        return True

    async def get_json(self, key: str) -> Any | None:
        """读取并解析指定键对应的对象值。

        Args: key。
        """
        raw = await self._run(self._client.get(key))
        if raw is None:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            _logger.warning("cache_value_corrupt", "缓存值不是合法 JSON")
            return None

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """写入带过期时间的序列化对象值。

        Args: key, value, ttl_s。
        """
        payload = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        await self._run(self._client.set(key, payload, ex=ttl_s))

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """仅当键不存在时写入值并设置过期时间。

        Args: key, value, ttl_s。
        """
        result = await self._run(
            self._client.set(key, value, ex=ttl_s, nx=True)
        )
        return bool(result)

    async def renew_if_owner(
        self,
        key: str,
        value: str,
        *,
        ttl_s: int,
        replacement: str | None = None,
    ) -> bool:
        """仅在当前值匹配持有者时续期并可选替换值。

        Args: key, value, ttl_s, replacement。
        """
        args = (
            (value, ttl_s)
            if replacement is None
            else (value, ttl_s, replacement)
        )
        return bool(
            await self._run(
                self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                    _RENEW_SCRIPT, 1, key, *args
                )
            )
        )

    async def delete_if_owner(
        self, key: str, value: str, *, related_key: str | None = None
    ) -> bool:
        """仅在当前值匹配持有者时删除键及其关联键。

        Args: key, value, related_key（随持有者键一同清理的关联键）。
        """
        keys = (key,) if related_key is None else (key, related_key)
        return bool(
            await self._run(
                self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                    _DELETE_SCRIPT, len(keys), *keys, value
                )
            )
        )

    async def get(self, key: str) -> str | None:
        """读取指定键对应的字符串值。

        Args: key。
        """
        return await self._run(self._client.get(key))

    async def delete(self, key: str) -> None:
        """删除指定键。

        Args: key。
        """
        await self._run(self._client.delete(key))

    async def add_to_set(self, key: str, *members: str) -> None:
        """向指定集合键添加一个或多个不重复成员。

        Args: key, members。
        """
        if not members:
            return
        await self._run(self._client.sadd(key, *members))

    async def pop_set(self, key: str, *, count: int = 100) -> list[str]:
        """从指定集合键原子弹出至多指定数量的成员。

        Args: key, count。
        """
        if count <= 0:
            return []
        raw = await self._run(self._client.spop(key, count))
        if raw is None:
            return []
        if isinstance(raw, str):
            return [raw]
        return [str(item) for item in raw]

    async def exists(self, key: str) -> bool:
        """判断指定键是否存在。

        Args: key。
        """
        return bool(await self._run(self._client.exists(key)))

    async def incr_in_window(self, key: str, *, window_s: int) -> int:
        """在指定时间窗口内对键执行自增并返回当前计数。

        Args: key, window_s。
        """
        pipeline = self._client.pipeline()
        pipeline.incr(key)
        pipeline.expire(key, window_s, nx=True)
        results = await self._run(pipeline.execute())
        return int(results[0])

    async def close(self) -> None:
        """关闭缓存客户端并释放连接资源。"""
        await self._client.aclose()

    @staticmethod
    async def _run(awaitable: Any) -> Any:
        """执行底层缓存操作并统一转换基础设施异常。

        Args: awaitable。
        """
        try:
            return await awaitable
        except RedisError as error:
            raise DependencyUnavailable(
                "缓存服务暂时不可用",
                context={"dependency": "redis"},
            ) from error
