"""提供带并发上限控制的异步口令散列能力。"""

import asyncio
from concurrent.futures import ThreadPoolExecutor

from lib.auth import PasswordHasher

TIMING_DECOY = (  # 不存在凭据时用于平衡散列校验耗时的占位值
    "$argon2id$v=19$m=65536,t=3,p=4$"
    "AAAAAAAAAAAAAAAAAAAAAA$0000000000000000000000000000000"
)


class BoundedHasher:
    """提供带并发上限控制的异步口令散列器。"""

    def __init__(
        self, hasher: PasswordHasher, *, max_concurrency: int, name: str
    ) -> None:
        """初始化口令散列器及其并发控制配置。

        Args: hasher, max_concurrency, name。
        """
        self._hasher = hasher
        self._pool = ThreadPoolExecutor(
            max_workers=max_concurrency,
            thread_name_prefix=f"argon2-{name}",
        )

    async def hash(self, raw: str) -> str:
        """异步计算明文口令的散列值。

        Args: raw。
        """
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._pool, self._hasher.hash, raw)

    async def verify(self, raw: str, hashed: str) -> bool:
        """异步校验明文口令与散列值是否匹配。

        Args: raw, hashed。
        """
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            self._pool, self._hasher.verify, raw, hashed
        )

    def needs_rehash(self, hashed: str) -> bool:
        """判断给定散列值是否需要重新散列。

        Args: hashed。
        """
        return self._hasher.needs_rehash(hashed)

    async def close(self) -> None:
        """关闭散列器并释放其占用的运行资源。"""
        self._pool.shutdown(wait=False, cancel_futures=True)
