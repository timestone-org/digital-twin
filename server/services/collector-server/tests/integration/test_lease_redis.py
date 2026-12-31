"""验证领导者租约在 Redis 上的获取、续租、释放与不可达拒任契约。"""

from uuid import uuid4

import pytest
from redis.asyncio import Redis

from collector_server.lease import RedisLease

TTL_S = 5  # 测试租约过期时间（秒）


@pytest.fixture
def key() -> str:
    """一把每条用例都不一样的租约键。"""
    return f"collect:test:leader:{uuid4()}"


def _lease(url: str, key: str, token: str) -> RedisLease:
    """按指定连接、键与持有者标识创建测试租约对象。

    Args: url, key, token。
    """
    return RedisLease(url=url, key=key, token=token, ttl_s=TTL_S)


async def test_only_the_first_replica_takes_the_lease(
    redis_url: str, key: str
) -> None:
    """验证并发竞争时仅首个副本能成功获取租约。

    Args: redis_url, key。
    """
    first = _lease(redis_url, key, "replica-a")
    second = _lease(redis_url, key, "replica-b")
    try:
        assert await first.acquire() is True
        assert await second.acquire() is False
    finally:
        await first.release()
        await first.close()
        await second.close()


async def test_a_replica_can_renew_its_own_lease(
    redis_url: str, key: str
) -> None:
    """验证持有租约的副本可以续租自身租约。

    Args: redis_url, key。
    """
    lease = _lease(redis_url, key, "replica-a")
    try:
        await lease.acquire()
        assert await lease.renew() is True
    finally:
        await lease.release()
        await lease.close()


async def test_a_replica_cannot_renew_someone_elses_lease(
    redis_url: str, key: str
) -> None:
    """验证非持有者副本无法续租他人的租约。

    Args: redis_url, key。
    """
    holder = _lease(redis_url, key, "replica-a")
    other = _lease(redis_url, key, "replica-b")
    try:
        await holder.acquire()
        assert await other.renew() is False
    finally:
        await holder.release()
        await holder.close()
        await other.close()


async def test_a_replica_cannot_release_someone_elses_lease(
    redis_url: str, key: str
) -> None:
    """验证非持有者副本无法释放他人的租约。

    Args: redis_url, key。
    """
    holder = _lease(redis_url, key, "replica-a")
    other = _lease(redis_url, key, "replica-b")
    try:
        await holder.acquire()
        await other.release()
        assert await other.acquire() is False
    finally:
        await holder.release()
        await holder.close()
        await other.close()


async def test_letting_go_hands_the_lease_over_immediately(
    redis_url: str, key: str
) -> None:
    """验证原持有者主动释放后其他副本可立即获取租约。

    Args: redis_url, key。
    """
    holder = _lease(redis_url, key, "replica-a")
    successor = _lease(redis_url, key, "replica-b")
    try:
        await holder.acquire()
        await holder.release()
        assert await successor.acquire() is True
    finally:
        await successor.release()
        await holder.close()
        await successor.close()


async def test_renewing_a_lease_nobody_holds_is_refused(
    redis_url: str, key: str
) -> None:
    """验证对无人持有的租约执行续租会被拒绝。

    Args: redis_url, key。
    """
    lease = _lease(redis_url, key, "replica-a")
    try:
        assert await lease.renew() is False
    finally:
        await lease.close()


async def test_an_unreachable_redis_means_not_leader() -> None:
    """验证 Redis 不可达时获取、续租与探测均返回失败。"""
    lease = RedisLease(
        url="redis://127.0.0.1:1/0",
        key="collect:test:leader:nowhere",
        token="replica-a",
        ttl_s=TTL_S,
        timeout_s=0.2,
    )
    try:
        assert await lease.acquire() is False
        assert await lease.renew() is False
        assert await lease.ping() is False
    finally:
        await lease.close()


async def test_reacquiring_on_the_same_replica_changes_the_owner(
    redis_url: str, key: str
) -> None:
    """验证同一副本释放后重新获取租约会生成新的持有者标识。

    Args: redis_url, key。
    """
    lease = _lease(redis_url, key, "replica-a")
    client = Redis.from_url(redis_url, decode_responses=True)
    try:
        assert await lease.acquire()
        first = await client.get(key)
        assert first
        await lease.release()
        assert await lease.acquire()
        assert await client.get(key) != first
    finally:
        await lease.release()
        await lease.close()
        await client.aclose()
