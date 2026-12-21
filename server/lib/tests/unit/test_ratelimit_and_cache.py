"""验证限流器与缓存测试替身的语义及公开接口一致性契约。"""

import inspect

import pytest

from lib.cache.client import Cache
from lib.cache.protocol import CacheLike
from lib.errors import DependencyUnavailable, RateLimited
from lib.ratelimit import FixedWindowLimiter
from lib.testing import InMemoryCache, UnavailableCache


def public_surface(target: type) -> dict[str, str]:
    """提取目标类的公开方法签名映射。

    Args: target。
    """
    return {
        name: str(inspect.signature(member))
        for name, member in inspect.getmembers(
            target, predicate=inspect.isfunction
        )
        if not name.startswith("_")
    }


@pytest.mark.parametrize(
    "double", [InMemoryCache, UnavailableCache], ids=["memory", "unavailable"]
)
def test_cache_doubles_match_the_real_public_surface(
    double: type,
) -> None:
    """验证缓存替身与真实客户端的公开方法签名一致。

    Args: double。
    """
    expected = public_surface(Cache)
    actual = public_surface(double)
    assert set(expected) <= set(actual)
    for name, signature in expected.items():
        assert actual[name] == signature, name


def test_protocol_declares_the_same_names_as_the_real_client() -> None:
    """验证缓存协议声明与真实客户端公开方法名一致。"""
    declared = {name for name in dir(CacheLike) if not name.startswith("_")}
    assert declared == set(public_surface(Cache))


async def test_only_the_owner_can_renew_a_key() -> None:
    """验证仅键持有者可成功续期且他人续期无效。"""
    cache = InMemoryCache()
    await cache.set_if_absent("lock", "mine", ttl_s=10)

    assert await cache.renew_if_owner("lock", "mine", ttl_s=60) is True
    assert await cache.renew_if_owner("lock", "theirs", ttl_s=60) is False
    assert cache.ttl_s["lock"] == 60


async def test_renewing_a_key_nobody_holds_changes_nothing() -> None:
    """验证对无人持有的键续期返回失败且不写入过期时间。"""
    cache = InMemoryCache()

    assert await cache.renew_if_owner("lock", "mine", ttl_s=60) is False
    assert "lock" not in cache.ttl_s


async def test_an_unavailable_cache_refuses_to_renew_rather_than_lie() -> None:
    """验证缓存不可达时续期抛出依赖不可用异常。"""
    with pytest.raises(DependencyUnavailable):
        await UnavailableCache().renew_if_owner("lock", "mine", ttl_s=60)


async def test_limiter_allows_up_to_the_limit_then_rejects() -> None:
    """验证限流器在额度内放行并在超限后拒绝。"""
    limiter = FixedWindowLimiter(
        cache=InMemoryCache(), namespace="login", limit=3, window_s=60
    )
    for _ in range(3):
        await limiter.hit("alice")
    with pytest.raises(RateLimited):
        await limiter.hit("alice")


async def test_limiter_counts_each_identity_separately() -> None:
    """验证限流器按身份标识独立计数。"""
    cache = InMemoryCache()
    limiter = FixedWindowLimiter(
        cache=cache, namespace="login", limit=1, window_s=60
    )
    await limiter.hit("alice")
    await limiter.hit("bob")
    assert cache.store["ratelimit:login:alice"] == "1"
    assert cache.store["ratelimit:login:bob"] == "1"


async def test_reset_clears_the_counter() -> None:
    """验证重置操作会清除对应身份的限流计数。"""
    cache = InMemoryCache()
    limiter = FixedWindowLimiter(
        cache=cache, namespace="login", limit=1, window_s=60
    )
    await limiter.hit("alice")
    await limiter.reset("alice")
    assert "ratelimit:login:alice" not in cache.store
    await limiter.hit("alice")
    assert cache.store["ratelimit:login:alice"] == "1"


async def test_limiter_fails_closed_when_the_cache_is_unreachable() -> None:
    """验证缓存不可达时限流器抛出依赖不可用异常。"""
    limiter = FixedWindowLimiter(
        cache=UnavailableCache(), namespace="login", limit=3, window_s=60
    )
    with pytest.raises(DependencyUnavailable):
        await limiter.hit("alice")


async def test_in_memory_cache_roundtrips_json_and_ttl() -> None:
    """验证内存缓存支持 JSON 读写、过期时间记录与删除。"""
    cache = InMemoryCache()
    await cache.set_json("k", {"a": 1}, ttl_s=30)
    assert await cache.get_json("k") == {"a": 1}
    assert cache.ttl_s["k"] == 30
    await cache.delete("k")
    assert await cache.get_json("k") is None


async def test_set_if_absent_is_the_mutual_exclusion_primitive() -> None:
    """验证键不存在时写入操作具备互斥语义。"""
    cache = InMemoryCache()
    assert await cache.set_if_absent("lock", "owner", ttl_s=5)
    assert not await cache.set_if_absent("lock", "other", ttl_s=5)


async def test_corrupt_json_reads_as_none_rather_than_raising() -> None:
    """验证损坏的 JSON 缓存值读取为空而不抛异常。"""
    cache = InMemoryCache()
    cache.store["k"] = "{not json"
    assert await cache.get_json("k") is None


async def test_the_fake_cache_sees_set_keys_like_redis_does() -> None:
    """验证缓存替身对集合键的存在检查与删除行为一致。"""
    cache = InMemoryCache()
    await cache.add_to_set("k", "a")
    assert await cache.exists("k") is True
    await cache.delete("k")
    assert await cache.exists("k") is False
    assert "k" not in cache.sets


async def test_pop_set_drains_members_atomically_with_limit() -> None:
    """验证集合弹出按上限移除成员并在空集时清理键。"""
    cache = InMemoryCache()
    await cache.add_to_set("dirty", "b", "a", "c")
    assert await cache.pop_set("dirty", count=2) == ["a", "b"]
    assert await cache.pop_set("dirty", count=5) == ["c"]
    assert await cache.pop_set("dirty", count=5) == []
    assert await cache.exists("dirty") is False
    assert await cache.pop_set("dirty", count=0) == []
    with pytest.raises(DependencyUnavailable):
        await UnavailableCache().pop_set("dirty")


async def test_real_cache_pop_set_handles_zero_none_str_and_list() -> None:
    """验证真实缓存客户端 pop_set 正确处理零上限、空值、单值与多值返回。"""

    class _FakeRedis:
        """按预设队列返回 SPOP 结果的异步客户端替身。"""

        def __init__(self, replies: list[object]) -> None:
            """初始化应答队列。Args: replies。"""
            self.replies = replies
            self.calls: list[tuple[str, int]] = []

        async def spop(self, key: str, count: int) -> object:
            """记录调用并弹出下一条模拟返回值。Args: key, count。"""
            self.calls.append((key, count))
            return self.replies.pop(0)

    redis = _FakeRedis([None, "one", ["a", "b"]])
    cache = Cache(url="redis://unused:6379/0")
    cache._client = redis  # type: ignore[assignment]  # 测试注入

    assert await cache.pop_set("dirty", count=0) == []
    assert redis.calls == []
    assert await cache.pop_set("dirty", count=5) == []
    assert await cache.pop_set("dirty", count=5) == ["one"]
    assert await cache.pop_set("dirty", count=5) == ["a", "b"]
    assert redis.calls == [("dirty", 5), ("dirty", 5), ("dirty", 5)]
