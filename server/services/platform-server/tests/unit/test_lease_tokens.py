"""验证单活租约令牌、共享连接所有权、角色按需装配与关停隔离契约。"""

from dataclasses import replace
from typing import cast
from unittest.mock import AsyncMock

import pytest
from redis.asyncio import Redis

from lib.cache import Cache
from platform_server.container import (
    MODELING_RETENTION_LEASE_TTL_S,
    PUBLISHER_LEASE_KEY,
    REPORT_SCHEDULER_LEASE_TTL_S,
    _build_lease,
    build_container,
)
from platform_server.lease import RedisLease
from platform_server.settings import ROLE_API, ROLE_PUBLISHER, ROLE_WORKER
from unit.wiring_fakes import build_container as build_fake_container
from unit.wiring_fakes import build_settings


def _token_of(lease: object) -> str:
    """获取租约对象的令牌字符串。Args: lease。"""
    assert isinstance(lease, RedisLease)
    return lease._token


def test_two_processes_on_one_host_hold_different_tokens() -> None:
    """验证同主机下构造的两份租约持有不同令牌。"""
    settings = build_settings(instance="same-host")
    first = _token_of(
        _build_lease(
            settings, PUBLISHER_LEASE_KEY, ttl_s=settings.publish_lease_ttl_s
        )
    )
    second = _token_of(
        _build_lease(
            settings, PUBLISHER_LEASE_KEY, ttl_s=settings.publish_lease_ttl_s
        )
    )
    assert first != second


def test_the_token_still_names_the_instance() -> None:
    """验证租约令牌包含实例标识前缀。"""
    settings = build_settings(instance="same-host")
    token = _token_of(
        _build_lease(
            settings, PUBLISHER_LEASE_KEY, ttl_s=settings.publish_lease_ttl_s
        )
    )
    assert token.startswith("same-host:")


def test_redis_lease_requires_exactly_one_of_url_or_client() -> None:
    """验证 RedisLease 必须且只能传入 url 或 client 之一。"""
    fake_client = cast(Redis, object())
    with pytest.raises(ValueError, match="url"):
        RedisLease(key="k", token="t", ttl_s=10)
    with pytest.raises(ValueError, match="不能同时"):
        RedisLease(
            url="redis://127.0.0.1:6379/0",
            client=fake_client,
            key="k",
            token="t",
            ttl_s=10,
        )


async def test_shared_client_lease_does_not_close_injected_redis_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证外部注入共享客户端时单租约关闭不回收共享池，自有连接正常关闭。

    Args: monkeypatch。
    """

    class _SpyRedis:
        """记录异步关闭次数的最小 Redis 客户端替身。"""

        def __init__(self) -> None:
            """初始化关闭计数器。"""
            self.closed = 0

        async def aclose(self) -> None:
            """记录一次异步关闭调用。"""
            self.closed += 1

    shared = _SpyRedis()
    shared_lease = RedisLease(
        client=cast(Redis, shared),
        key="platform:test:shared",
        token="worker-1:a",
        ttl_s=30,
    )
    await shared_lease.close()
    assert shared.closed == 0

    owned_lease = RedisLease(
        url="redis://127.0.0.1:6379/0",
        key="platform:test:owned",
        token="publisher-1:a",
        ttl_s=15,
    )
    owned_spy = AsyncMock(wraps=owned_lease._client.aclose)
    monkeypatch.setattr(owned_lease._client, "aclose", owned_spy)
    await owned_lease.close()
    assert owned_spy.await_count == 1


async def test_api_container_skips_role_exclusive_leases_and_viewer_pool() -> (
    None
):
    """验证 api 角色不装配发布订阅库与任何单活租约，错用角色依赖即报错。"""
    container = build_container(build_settings(role=ROLE_API))
    try:
        assert container.publisher_parts is None
        assert container.worker_leases is None
        with pytest.raises(RuntimeError, match="publisher"):
            container.require_publisher_parts()
        with pytest.raises(RuntimeError, match="worker"):
            container.require_worker_leases()
        step_names = [step.name for step in container.close_steps()]
        assert "lease" not in step_names
        assert "lease_redis" not in step_names
        assert "viewer_database" not in step_names
        assert "report_scheduler_lease" not in step_names
    finally:
        await container.close()


async def test_publisher_container_builds_single_owned_lease() -> None:
    """验证 publisher 角色仅装配自有单租约与订阅池，不装配 worker 租约。"""
    settings = build_settings(role=ROLE_PUBLISHER, instance="publisher-1")
    container = build_container(settings)
    try:
        assert container.worker_leases is None
        with pytest.raises(RuntimeError, match="worker"):
            container.require_worker_leases()
        parts = container.require_publisher_parts()
        assert isinstance(parts.lease, RedisLease)
        assert parts.lease._ttl_s == settings.publish_lease_ttl_s
        assert parts.lease._should_close_client is True
        step_names = [step.name for step in container.close_steps()]
        assert "lease" in step_names
        assert "viewer_database" in step_names
        assert "lease_redis" not in step_names
    finally:
        await container.close()


async def test_worker_container_shares_one_redis_client_and_closes_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 worker 六把租约共享单一 Redis 连接并由容器关停时统一关闭一次。

    Args: monkeypatch。
    """
    settings = build_settings(role=ROLE_WORKER, instance="worker-1")
    container = build_container(settings)
    assert container.publisher_parts is None
    with pytest.raises(RuntimeError, match="publisher"):
        container.require_publisher_parts()
    leases = container.require_worker_leases()
    shared_client = leases.redis
    assert shared_client is not None

    expected_ttls = (
        (leases.ac_publish, settings.acpublish_lease_ttl_s),
        (leases.ac_daily, settings.acdaily_lease_ttl_s),
        (leases.dataset, settings.dataset_lease_ttl_s),
        (leases.dataset_retention, settings.dataset_retention_lease_ttl_s),
        (leases.modeling_retention, MODELING_RETENTION_LEASE_TTL_S),
        (leases.report_scheduler, REPORT_SCHEDULER_LEASE_TTL_S),
    )
    for lease, ttl_s in expected_ttls:
        assert isinstance(lease, RedisLease)
        assert lease._client is shared_client
        assert lease._should_close_client is False
        assert lease._ttl_s == ttl_s

    aclose_spy = AsyncMock(wraps=shared_client.aclose)
    monkeypatch.setattr(shared_client, "aclose", aclose_spy)
    try:
        for lease, _ in expected_ttls:
            await lease.close()
        assert aclose_spy.await_count == 0
    finally:
        await container.close()
    assert aclose_spy.await_count == 1


async def test_container_close_isolates_step_failures() -> None:
    """验证单项资源关闭失败时仍继续释放后续资源与主数据库连接池。"""

    class _BrokenCache:
        """在关闭时固定抛错的缓存替身。"""

        async def close(self) -> None:
            """抛出模拟关闭故障。"""
            raise RuntimeError("cache close failed")

    ledger: list[str] = []
    container = replace(
        build_fake_container(ledger, settings=build_settings(role=ROLE_API)),
        cache=cast(Cache, _BrokenCache()),
    )
    await container.close()
    assert "stream" in ledger
    assert "command_bus" in ledger
    assert ledger[-1] == "database"
