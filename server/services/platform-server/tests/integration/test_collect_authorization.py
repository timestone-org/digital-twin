"""验证采集面端点按读取、管理与现场操作权限码独立鉴权。"""

import httpx
import pytest
from conftest import SignHeaders

from integration.collect_helpers import (
    HISTORIES,
    POINTS,
    SOURCES,
    create_points,
    create_source,
    source_body,
)
from platform_server.apps.collect.catalog import (
    COLLECT_MANAGE,
    COLLECT_OPERATE,
    COLLECT_VIEW,
)

pytestmark = pytest.mark.requires_postgres


async def test_reading_sources_needs_the_view_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证读取采集源列表需要查看权限码。

    Args: app_client, sign。
    """
    response = await app_client.get(SOURCES, headers=sign([COLLECT_MANAGE]))
    assert response.status_code == 403


async def test_the_view_code_alone_cannot_create_a_source(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅有查看权限码时无法创建采集源。

    Args: app_client, sign。
    """
    response = await app_client.post(
        SOURCES, json=source_body(), headers=sign([COLLECT_VIEW])
    )
    assert response.status_code == 403


async def test_the_manage_code_cannot_touch_the_field(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证管理权限码不能执行采集源连接测试。

    Args: app_client, sign。
    """
    source = await create_source(app_client)
    response = await app_client.post(
        f"{SOURCES}/{source['id']}:test", headers=sign([COLLECT_MANAGE])
    )
    assert response.status_code == 403


async def test_the_operate_code_cannot_change_the_configuration(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证操作权限码不能创建采集源配置。

    Args: app_client, sign。
    """
    response = await app_client.post(
        SOURCES, json=source_body(), headers=sign([COLLECT_OPERATE])
    )
    assert response.status_code == 403


async def test_writing_a_value_needs_the_operate_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证点位写值操作需要现场操作权限码。

    Args: app_client, sign。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    response = await app_client.post(
        f"{POINTS}/{batch['items'][0]['id']}:write",
        json={"value": 1},
        headers={
            **sign([COLLECT_MANAGE]),
            "Idempotency-Key": "write-guard-1",
        },
    )
    assert response.status_code == 403


async def test_reading_history_needs_the_view_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证读取历史数据需要查看权限码。

    Args: app_client, sign。
    """
    response = await app_client.get(
        HISTORIES,
        params={
            "node_keys": ["0192f0c0-0000-7000-8000-00000000abcd:outlet_temp"],
            "range_start": "2026-08-01T00:00:00Z",
            "range_end": "2026-08-02T00:00:00Z",
        },
        headers=sign([COLLECT_OPERATE]),
    )
    assert response.status_code == 403


async def test_an_unsigned_caller_is_unauthenticated(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺少有效签名的采集请求返回 401。

    Args: app_client。
    """
    response = await app_client.get(
        SOURCES, headers={"X-Auth-User-Id": "", "X-Auth-Sig": ""}
    )
    assert response.status_code == 401


async def test_a_dashboard_only_caller_cannot_read_sources(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具大屏查看权限的调用方不能读取采集源。

    Args: app_client, sign。
    """
    response = await app_client.get(SOURCES, headers=sign(["dashboard:view"]))
    assert response.status_code == 403
