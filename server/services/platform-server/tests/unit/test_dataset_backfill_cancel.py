"""验证旧持有者释放回填锁后接任任务的取消标志仍有效。"""

import asyncio
import uuid

from lib.testing import InMemoryCache
from platform_server.apps.dataset.services.backfill_jobs import BackfillJobs


class _InterleavedCache(InMemoryCache):
    """在旧持有者释放锁时暂停清理的测试缓存。"""

    def __init__(self) -> None:
        """初始化并发交错控制事件。"""
        super().__init__()
        self.released = asyncio.Event()
        self.resume_cleanup = asyncio.Event()

    async def delete_if_owner(
        self, key: str, value: str, *, related_key: str | None = None
    ) -> bool:
        """按持有者删除键，并在指定持有者删除后等待恢复信号。

        Args: key, value, related_key。
        """
        if related_key is None:
            deleted = await super().delete_if_owner(key, value)
        else:
            deleted = await super().delete_if_owner(
                key, value, related_key=related_key
            )
        if deleted and value == "old-owner":
            self.released.set()
            await self.resume_cleanup.wait()
        return deleted


async def test_old_release_preserves_the_next_owners_cancel_request() -> None:
    """验证旧持有者延迟收尾不会清除新持有者的取消请求。"""
    cache = _InterleavedCache()
    jobs = BackfillJobs(store=cache)
    table_id = uuid.UUID("00000000-0000-7000-8000-000000000001")
    assert await jobs.claim(table_id, "old-owner")
    cleanup = asyncio.create_task(jobs.release(table_id, "old-owner"))
    try:
        await cache.released.wait()
        assert await jobs.claim(table_id, "new-owner")
        await jobs.clear_cancel(table_id)
        await jobs.request_cancel(table_id)
        cache.resume_cleanup.set()
        await cleanup
        assert await jobs.renew(table_id, "new-owner")
        assert await jobs.is_cancelled(table_id)
    finally:
        cache.resume_cleanup.set()
        await cleanup
