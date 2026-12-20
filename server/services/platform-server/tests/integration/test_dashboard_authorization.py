"""验证大屏接口的签名认证与权限校验契约。"""

import httpx
import pytest
from conftest import SignHeaders

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    MODULE_TYPES_URL,
    PROJECTS_URL,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)

pytestmark = pytest.mark.requires_postgres

HTTP_OK = 200  # 成功状态码
HTTP_UNAUTHENTICATED = 401  # 未认证状态码
HTTP_FORBIDDEN = 403  # 无权限状态码
MISSING_ID = "00000000-0000-7000-8000-000000000000"  # 不存在的测试标识


async def test_a_request_without_a_signature_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺少有效签名的请求返回 401。Args: app_client。"""
    response = await app_client.get(
        MODULE_TYPES_URL, headers={"X-Auth-Sig": ""}
    )
    assert response.status_code == HTTP_UNAUTHENTICATED
    assert response.json()["code"] == 40100


async def test_forged_identity_headers_are_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证伪造身份头与签名请求返回 401。Args: app_client。"""
    forged = {
        "X-Auth-User-Id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
        "X-Auth-Role": "admin",
        "X-Auth-Permissions": "W10",
        "X-Auth-Exp": "99999999999",
        "X-Auth-Sig": "0" * 64,
    }
    response = await app_client.post(
        PROJECTS_URL, json={"name": "伪造项目"}, headers=forged
    )
    assert response.status_code == HTTP_UNAUTHENTICATED


async def test_a_viewer_cannot_create_a_project(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具查看权限的用户不能创建项目。Args: app_client, sign。"""
    response = await app_client.post(
        PROJECTS_URL, json={"name": "光伏"}, headers=sign([DASHBOARD_VIEW])
    )
    assert response.status_code == HTTP_FORBIDDEN
    assert response.json()["code"] == 40106


async def test_an_editor_cannot_delete_a_dashboard(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的用户不能删除大屏。Args: app_client, sign。"""
    response = await app_client.delete(
        f"{DASHBOARDS_URL}/{MISSING_ID}",
        headers=sign([DASHBOARD_VIEW, DASHBOARD_EDIT]),
    )
    assert response.status_code == HTTP_FORBIDDEN


async def test_a_viewer_can_read_the_module_catalog(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证具查看权限的用户可读取模块目录。Args: app_client, sign。"""
    response = await app_client.get(
        MODULE_TYPES_URL, headers=sign([DASHBOARD_VIEW])
    )
    assert response.status_code == HTTP_OK
