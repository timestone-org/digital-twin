"""提供支持多副本共享配额的固定窗口限流器。"""

from dataclasses import dataclass

from lib.cache.client import Cache
from lib.errors.base import RateLimited


@dataclass(frozen=True)
class FixedWindowLimiter:
    """按命名空间与主体维度执行固定窗口限流。"""

    cache: Cache
    namespace: str
    limit: int
    window_s: int
    message: str = "请求过于频繁，请稍后再试"

    async def hit(self, identity: str) -> int:
        """记录一次请求并返回当前窗口累计次数，超限时拒绝。

        Args: identity（限流主体标识）。
        """
        count = await self.cache.incr_in_window(
            self._key(identity), window_s=self.window_s
        )
        if count > self.limit:
            raise RateLimited(
                self.message,
                context={
                    "namespace": self.namespace,
                    "limit": self.limit,
                    "window_s": self.window_s,
                },
            )
        return count

    async def reset(self, identity: str) -> None:
        """清除指定主体在当前窗口的计数。

        Args: identity。
        """
        await self.cache.delete(self._key(identity))

    def _key(self, identity: str) -> str:
        """生成指定主体的限流计数键。

        Args: identity。
        """
        return f"ratelimit:{self.namespace}:{identity}"
