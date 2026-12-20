"""端到端验证采集服务启动、健康探针、就绪探针、路由隔离与计划变更刷新。"""

import asyncio
from collections.abc import AsyncIterator

import httpx
import pytest

from collector_server.app import build_app
from collector_server.apps.collect.plan.client import PlanClient
from collector_server.container import Container
from collector_server.settings import API_PREFIX, Settings
from collectwire import CollectPlan
from lib.cache import PubSub

pytestmark = [
    pytest.mark.requires_postgres,
    pytest.mark.requires_redis,
]


@pytest.fixture
async def client(
    live_settings: Settings, redis_url: str, database: object
) -> AsyncIterator[httpx.AsyncClient]:
    """提供运行完整服务生命周期的测试客户端。

    Args: live_settings, redis_url, database。
    """
    assert redis_url
    assert database is not None
    app = build_app(live_settings)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://collector-test", timeout=30
        ) as opened:
            yield opened


async def test_liveness_answers_without_touching_any_dependency(
    client: httpx.AsyncClient,
) -> None:
    """验证存活探针在不访问外部依赖时正常返回存活状态。

    Args: client。
    """
    response = await client.get(f"{API_PREFIX}/health")
    assert response.status_code == 200
    assert response.json() == {"status": "alive"}


async def test_readiness_reports_ready_even_without_a_plan(
    client: httpx.AsyncClient,
) -> None:
    """验证在无采集计划时就绪探针仍返回就绪状态。

    Args: client。
    """
    response = await client.get(f"{API_PREFIX}/ready")
    assert response.status_code == 200
    assert response.json()["status"] == "ready"


async def test_the_service_exposes_no_business_routes(
    client: httpx.AsyncClient,
) -> None:
    """验证采集服务不对外暴露业务管理路由。

    Args: client。
    """
    response = await client.get(f"{API_PREFIX}/collect-sources")
    assert response.status_code == 404


@pytest.mark.usefixtures("database")
async def test_plan_change_notification_refreshes_before_periodic_poll(
    live_settings: Settings,
    redis_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证收到计划变更通知后会在周期轮询前及时刷新当前计划。

    Args: live_settings, redis_url, monkeypatch。
    """
    version = "initial"
    fetched = asyncio.Queue[str]()

    async def fetch(_: PlanClient) -> CollectPlan:
        """返回当前测试版本的采集计划并记录拉取事件。

        Args: _。
        """
        fetched.put_nowait(version)
        return CollectPlan(version=version, sources=())

    monkeypatch.setattr(PlanClient, "fetch", fetch)
    settings = live_settings.model_copy(update={"plan_refresh_interval_s": 60})
    app = build_app(settings)
    container: Container = app.state.container
    pubsub = PubSub(url=redis_url)
    try:
        async with app.router.lifespan_context(app), asyncio.timeout(2):
            assert await fetched.get() == "initial"
            assert await fetched.get() == "initial"
            version = "updated"
            topic = "collect:plan:changed"
            for _ in range(100):
                if await pubsub.publish(topic, {"kind": "plan_changed"}):
                    break
                await asyncio.sleep(0.01)
            else:
                pytest.fail("采集进程未订阅计划变更频道")
            assert await fetched.get() == "updated"
            assert container.plan.current is not None
            assert container.plan.current.version == "updated"
    finally:
        await pubsub.close()
