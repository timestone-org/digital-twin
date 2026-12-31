"""验证发布者租约在真实 Redis 上的抢占、续租、释放与故障降级语义。"""

from uuid import uuid4

import pytest

from platform_server.lease import RedisLease

TTL_S = 5  # 测试租约有效期秒数


@pytest.fixture
def lease_key() -> str:
    """生成用例独立的租约键名。"""
    return f"platform:test:publisher:{uuid4()}"


def build_lease(url: str, key: str, token: str) -> RedisLease:
    """构造指定副本持有的租约对象。Args: url, key, token。"""
    return RedisLease(url=url, key=key, token=token, ttl_s=TTL_S)


async def test_only_the_first_replica_takes_the_lease(
    redis_url: str, lease_key: str
) -> None:
    """验证同一时刻仅首个副本能成功获取租约。Args: redis_url, lease_key。"""
    first = build_lease(redis_url, lease_key, "publisher-a")
    second = build_lease(redis_url, lease_key, "publisher-b")
    try:
        assert await first.acquire() is True
        assert await second.acquire() is False
    finally:
        await first.release()
        await first.close()
        await second.close()


async def test_a_replica_renews_its_own_lease(
    redis_url: str, lease_key: str
) -> None:
    """验证持锁副本可以成功续租自身租约。Args: redis_url, lease_key。"""
    lease = build_lease(redis_url, lease_key, "publisher-a")
    try:
        await lease.acquire()
        assert await lease.renew() is True
    finally:
        await lease.release()
        await lease.close()


async def test_a_replica_cannot_renew_someone_elses_lease(
    redis_url: str, lease_key: str
) -> None:
    """验证其他副本无法续租非自身持有的租约。Args: redis_url, lease_key。"""
    holder = build_lease(redis_url, lease_key, "publisher-a")
    other = build_lease(redis_url, lease_key, "publisher-b")
    try:
        await holder.acquire()
        assert await other.renew() is False
    finally:
        await holder.release()
        await holder.close()
        await other.close()


async def test_standing_down_lets_the_standby_take_over_at_once(
    redis_url: str, lease_key: str
) -> None:
    """验证持有方释放租约后备副本可立即接管。Args: redis_url, lease_key。"""
    holder = build_lease(redis_url, lease_key, "publisher-a")
    standby = build_lease(redis_url, lease_key, "publisher-b")
    try:
        await holder.acquire()
        await holder.release()
        assert await standby.acquire() is True
    finally:
        await standby.release()
        await holder.close()
        await standby.close()


async def test_a_replica_cannot_release_someone_elses_lease(
    redis_url: str, lease_key: str
) -> None:
    """验证其他副本无法释放非自身持有的租约。Args: redis_url, lease_key。"""
    holder = build_lease(redis_url, lease_key, "publisher-a")
    other = build_lease(redis_url, lease_key, "publisher-b")
    try:
        await holder.acquire()
        await other.release()
        assert await holder.renew() is True
    finally:
        await holder.release()
        await holder.close()
        await other.close()


async def test_an_unreachable_redis_is_read_as_not_being_leader() -> None:
    """验证 Redis 不可达时获取与续租均失败以判定非主。"""
    lease = RedisLease(
        url="redis://127.0.0.1:1/0",
        key="platform:test:unreachable",
        token="publisher-a",
        ttl_s=TTL_S,
        timeout_s=0.2,
    )
    try:
        assert await lease.acquire() is False
        assert await lease.renew() is False
    finally:
        await lease.close()
