"""BDM 目录权限与流水线源节点在真实事务边界上的装配。"""

import json
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx
import pytest
from conftest import SignHeaders
from unit.database_fakes import MakerSessions
from unit.modeling_fakes import DirectRunner
from unit.test_modeling_bdm import connection, series_response, success

from integration.modeling_helpers import (
    PIPELINES,
    RUNS,
    create_pipeline,
    edge,
    node,
)
from platform_server.apps.modeling.api import modeling_bdm
from platform_server.apps.modeling.services import bdm_catalog, bdm_frame
from platform_server.apps.modeling.services.bdm_client import (
    BdmClient,
    BdmConnection,
)
from platform_server.apps.modeling.services.run_dispatch import (
    DispatchOptions,
    execute_run,
)
from platform_server.apps.modeling.services.run_pool import NodePool

pytestmark = pytest.mark.requires_postgres
CATALOG = "/api/v1/platform/modeling-bdm-catalogs"  # BDM 点位目录接口路径


@pytest.fixture
def bdm_pool() -> Iterator[NodePool]:
    """提供测试期间使用的建模节点执行池。"""
    pool = NodePool(factory=lambda: ThreadPoolExecutor(max_workers=1))
    try:
        yield pool
    finally:
        pool.shutdown()


def install_transport(
    monkeypatch: pytest.MonkeyPatch,
    respond: Callable[[httpx.Request], httpx.Response],
) -> None:
    """为 BDM 接口装配模拟 HTTP 传输层。Args: monkeypatch, respond。"""

    def client(_connection: BdmConnection) -> BdmClient:
        """创建绑定模拟传输层的 BDM 客户端。Args: _connection。"""
        return BdmClient(connection(), transport=httpx.MockTransport(respond))

    monkeypatch.setattr(bdm_frame, "BdmClient", client)
    monkeypatch.setattr(bdm_catalog, "BdmClient", client)
    monkeypatch.setattr(
        modeling_bdm, "configured_connection", lambda _settings: connection()
    )


async def test_catalog_requires_modeling_view_and_returns_platform_envelope(
    app_client: httpx.AsyncClient,
    sign: SignHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证点位目录接口鉴权并返回标准信封。

    Args: app_client, sign, monkeypatch。
    """
    requests: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """返回模拟的点位目录查询结果。Args: request。"""
        requests.append(str(request.url))
        assert request.url.params["includeUnqueryable"] == "true"
        return success(
            {
                "total": 1,
                "page": 1,
                "pageSize": 50,
                "systemFilterAvailable": False,
                "items": [
                    {
                        "pointId": "p1",
                        "code": "P_1",
                        "name": "温度",
                        "historyAvailable": True,
                    }
                ],
            }
        )

    install_transport(monkeypatch, respond)
    response = await app_client.get(
        CATALOG, params={"name": "温度", "include_unqueryable": True}
    )
    assert response.status_code == 200
    assert response.json()["code"] == 0
    assert response.json()["trace_id"]
    assert response.json()["data"]["items"][0]["identifier"] == "p1"
    response = await app_client.get(CATALOG, headers=sign(codes=()))
    assert response.status_code == 403
    assert len(requests) == 1
    assert "name=%E6%B8%A9%E5%BA%A6" in requests[0]


async def test_system_catalog_uses_same_permission_and_platform_envelope(
    app_client: httpx.AsyncClient,
    sign: SignHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证系统目录接口鉴权并返回标准信封。

    Args: app_client, sign, monkeypatch。
    """

    def respond(request: httpx.Request) -> httpx.Response:
        """返回模拟的系统目录查询结果。Args: request。"""
        assert request.url.path.endswith("/points/systems")
        return success({"items": [], "systemFilterAvailable": False})

    install_transport(monkeypatch, respond)
    endpoint = "/api/v1/platform/modeling-bdm-systems"
    response = await app_client.get(endpoint)
    assert response.status_code == 200
    assert response.json()["data"] == {
        "items": [],
        "system_filter_available": False,
    }
    assert response.json()["trace_id"]
    denied = await app_client.get(endpoint, headers=sign(codes=()))
    assert denied.status_code == 403


@pytest.mark.parametrize("endpoint", ["capabilities", "indicators"])
async def test_discovery_routes_require_view_without_leaking_connection(
    app_client: httpx.AsyncClient,
    sign: SignHeaders,
    monkeypatch: pytest.MonkeyPatch,
    endpoint: str,
) -> None:
    """验证发现类接口校验权限且不泄露连接配置。

    Args: app_client, sign, monkeypatch, endpoint。
    """

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回空的发现接口模拟响应。Args: _request。"""
        return success({"items": [], "page": 1, "pageSize": 50})

    install_transport(monkeypatch, respond)
    path = f"/api/v1/platform/modeling-bdm-{endpoint}"
    response = await app_client.get(path)
    assert response.status_code == 200
    assert response.json()["code"] == 0
    assert "api_key" not in response.text
    assert "base_url" not in response.text
    if endpoint == "capabilities":
        assert response.json()["data"]["is_configured"]
    denied = await app_client.get(path, headers=sign(codes=()))
    assert denied.status_code == 403


async def test_indicator_page_limits_use_real_http_error(
    app_client: httpx.AsyncClient,
) -> None:
    """验证指标分页越界返回真实 HTTP 错误码。Args: app_client。"""
    response = await app_client.get(
        "/api/v1/platform/modeling-bdm-indicators?size=201"
    )
    assert response.status_code == 400


def graph(identifiers: list[str]) -> dict[str, Any]:
    """构造包含 BDM 源节点与列选择节点的流水线图。Args: identifiers。"""
    return {
        "format_version": "1.0",
        "nodes": [
            node(
                "source",
                "bdm_source",
                identifiers=identifiers,
                since="2026-10-24T16:00:00Z",
                until="2026-10-25T16:00:00Z",
                row_limit=1,
            ),
            node("select", "select_columns", columns=[identifiers[-1]]),
        ],
        "edges": [edge("joined", "source", "frame", "select", "frame")],
    }


@pytest.mark.parametrize("is_failing", [False, True])
async def test_worker_loads_bdm_frames_and_persists_node_outcomes(
    app_client: httpx.AsyncClient,
    worker_sessions: MakerSessions,
    monkeypatch: pytest.MonkeyPatch,
    is_failing: bool,
    bdm_pool: NodePool,
) -> None:
    """验证执行器拉取 BDM 数据并持久化节点结果。

    Args: app_client, worker_sessions, monkeypatch, is_failing, bdm_pool。
    """
    identifiers = [f"p{index}" for index in range(1, 17)]

    def respond(request: httpx.Request) -> httpx.Response:
        """按失败开关返回模拟时序数据或错误响应。Args: request。"""
        if is_failing:
            return httpx.Response(503, json={"code": 503})
        return series_response(
            [
                {"ct": "2026-10-25 01:00:00", "value": 12.5},
                {"ct": "2026-10-25 00:00:00", "value": 11.5},
            ],
            pointId=json.loads(request.content)["pointIds"][0],
        )

    install_transport(monkeypatch, respond)
    pipeline = await create_pipeline(
        app_client, f"bdm_{is_failing}", graph(identifiers)
    )
    started = await app_client.post(
        f"{PIPELINES}/{pipeline['id']}:run", json={"trigger": "manual"}
    )
    assert started.status_code == 202, started.text
    run_id = started.json()["data"]["id"]
    report = await execute_run(
        worker_sessions,
        run_id=uuid.UUID(run_id),
        options=DispatchOptions(
            runner=DirectRunner(),
            tz_offset_minutes=480,
            bdm_connection=connection(),
            pool=bdm_pool,
        ),
    )
    expected = "failed" if is_failing else "succeeded"
    assert report.status == expected
    details = (await app_client.get(f"{RUNS}/{run_id}")).json()["data"]
    assert details["status"] == expected
    assert [item["status"] for item in details["nodes"]] == (
        ["failed", "skipped"] if is_failing else ["succeeded", "succeeded"]
    )
    if not is_failing:
        assert details["row_count"] == 1
        assert details["is_source_truncated"] is True
