"""验证缓存客户端在真实 Redis 下的核心契约与不可达异常转换。"""

import asyncio
import uuid
from collections.abc import AsyncIterator

import pytest

from lib.cache import Cache
from lib.errors.base import DependencyUnavailable

WINDOW_S = 60  # 测试限流窗口秒数
TTL_S = 30  # 测试缓存过期秒数


@pytest.fixture
async def cache(redis_url: str) -> AsyncIterator[Cache]:
    """提供连接真实 Redis 的缓存客户端 fixture。

    Args: redis_url。
    """
    handle = Cache(url=redis_url, timeout_s=2.0)
    yield handle
    await handle.close()


@pytest.fixture
def key() -> str:
    """为每条用例生成独立的随机缓存键。"""
    return f"lib-test:{uuid.uuid4()}"


async def test_ping_is_true_against_a_live_server(cache: Cache) -> None:
    """验证连通存活服务时探活返回真。

    Args: cache。
    """
    assert await cache.ping() is True


async def test_json_round_trips_including_non_ascii(
    cache: Cache, key: str
) -> None:
    """验证含非 ASCII 字符的 JSON 载荷可无损存取。

    Args: cache, key。
    """
    await cache.set_json(key, {"名字": "张三", "n": 1}, ttl_s=TTL_S)
    assert await cache.get_json(key) == {"名字": "张三", "n": 1}


async def test_get_json_returns_none_for_a_missing_key(
    cache: Cache, key: str
) -> None:
    """验证读取不存在的键时返回空值。

    Args: cache, key。
    """
    assert await cache.get_json(key) is None


async def test_get_json_returns_none_when_the_value_is_corrupt(
    cache: Cache, key: str
) -> None:
    """验证缓存值为损坏 JSON 时安全返回空值。

    Args: cache, key。
    """
    await cache.set_json(key, "x", ttl_s=TTL_S)
    await cache.delete(key)
    await cache._run(cache._client.set(key, "{不是 json", ex=TTL_S))
    assert await cache.get_json(key) is None


async def test_set_if_absent_lets_exactly_one_caller_win(
    cache: Cache, key: str
) -> None:
    """验证仅当键不存在时写入能保证互斥成功。

    Args: cache, key。
    """
    assert await cache.set_if_absent(key, "first", ttl_s=TTL_S) is True
    assert await cache.set_if_absent(key, "second", ttl_s=TTL_S) is False
    assert await cache.get(key) == "first"


async def test_exists_and_delete_agree_on_presence(
    cache: Cache, key: str
) -> None:
    """验证存在性检查与删除操作结果一致。

    Args: cache, key。
    """
    assert await cache.exists(key) is False
    await cache.set_json(key, 1, ttl_s=TTL_S)
    assert await cache.exists(key) is True
    await cache.delete(key)
    assert await cache.exists(key) is False


async def test_incr_in_window_counts_up_from_one(
    cache: Cache, key: str
) -> None:
    """验证时间窗口计数从 1 开始逐次递增。

    Args: cache, key。
    """
    assert [
        await cache.incr_in_window(key, window_s=WINDOW_S) for _ in range(3)
    ] == [
        1,
        2,
        3,
    ]


async def test_incr_in_window_sets_the_ttl_only_on_the_first_hit(
    cache: Cache, key: str
) -> None:
    """验证时间窗口计数仅在首次命中时设置过期时长。

    Args: cache, key。
    """
    await cache.incr_in_window(key, window_s=WINDOW_S)
    first = await cache._client.ttl(key)
    await cache.incr_in_window(key, window_s=WINDOW_S * 10)
    assert await cache._client.ttl(key) <= first


async def test_adding_the_same_member_twice_leaves_one_copy(
    cache: Cache, key: str
) -> None:
    """验证向集合重复添加相同成员会保持去重语义。

    Args: cache, key。
    """
    await cache.add_to_set(key, "shift_output")
    await cache.add_to_set(key, "shift_output", "boiler_hourly")
    assert await cache._client.smembers(key) == {
        "shift_output",
        "boiler_hourly",
    }


async def test_adding_no_member_touches_nothing(cache: Cache, key: str) -> None:
    """验证传入空成员集合时不创建键且不报错。

    Args: cache, key。
    """
    await cache.add_to_set(key)
    assert await cache.exists(key) is False


async def test_unreachable_server_raises_a_domain_exception() -> None:
    """验证缓存服务不可达时抛出统一的依赖不可用异常。"""
    broken = Cache(url="redis://127.0.0.1:1/0", timeout_s=0.2)
    with pytest.raises(DependencyUnavailable):
        await broken.get("anything")
    await broken.close()


async def test_ping_returns_false_instead_of_raising() -> None:
    """验证缓存服务不可达时探活返回假而非抛异常。"""
    broken = Cache(url="redis://127.0.0.1:1/0", timeout_s=0.2)
    assert await broken.ping() is False
    await broken.close()


async def test_recovers_transparently_when_pooled_transport_is_closed(
    cache: Cache, key: str
) -> None:
    """验证连接池中空闲套接字底层传输已关闭时首次写命令自动重连并成功。

    Args: cache, key。
    """
    await cache.set_json(key, {"step": 1}, ttl_s=TTL_S)
    pool = cache._client.connection_pool
    assert pool._available_connections
    connection = pool._available_connections[0]
    writer = connection._writer
    assert writer is not None
    writer.transport.close()
    assert connection.is_connected is False

    assert (
        await cache.set_if_absent(f"{key}:claim", "owner", ttl_s=TTL_S) is True
    )
    assert await cache.get(f"{key}:claim") == "owner"


async def test_recovers_transparently_when_server_closes_idle_connection(
    cache: Cache, redis_url: str, key: str
) -> None:
    """验证服务端主动关闭空闲连接后首次命令能感知对端 EOF 并无感重连。

    Args: cache, redis_url, key。
    """
    await cache.set_json(key, {"step": 1}, ttl_s=TTL_S)
    client_id = await cache._client.client_id()
    pool = cache._client.connection_pool
    assert pool._available_connections
    connection = pool._available_connections[0]

    killer = Cache(url=redis_url, timeout_s=2.0)
    try:
        killed = await killer._client.execute_command(
            "CLIENT", "KILL", "ID", client_id
        )
        assert killed == 1
    finally:
        await killer.close()

    for _ in range(20):
        if connection._reader is not None and connection._reader.at_eof():
            break
        await asyncio.sleep(0.01)

    assert connection.is_connected is False
    assert (
        await cache.set_if_absent(f"{key}:eof", "recovered", ttl_s=TTL_S)
        is True
    )
    assert await cache.get(f"{key}:eof") == "recovered"
