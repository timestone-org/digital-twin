"""验证内部权限码全集端点的返回内容与鉴权契约的集成测试。"""

import httpx
import pytest

from auth_server.apps.auth import catalog
from auth_server.settings import INTERNAL_PREFIX

pytestmark = pytest.mark.requires_postgres

CODES = f"{INTERNAL_PREFIX}/permission-codes"  # 内部权限码查询路径


async def test_returns_exactly_the_catalog_codes(
    app_client: httpx.AsyncClient,
) -> None:
    """验证内部端点返回的权限码集合与目录定义完全一致。

    Args: app_client。
    """
    response = await app_client.get(CODES)
    assert response.status_code == 200
    payload = response.json()["data"]
    assert set(payload["codes"]) == catalog.ALL_CODES


async def test_codes_are_sorted_so_the_response_is_stable(
    app_client: httpx.AsyncClient,
) -> None:
    """验证返回的权限码列表按顺序稳定排列。

    Args: app_client。
    """
    response = await app_client.get(CODES)
    codes = response.json()["data"]["codes"]
    assert codes == sorted(codes)


async def test_requires_the_service_key(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺失或错误的服务级密钥会被拒绝访问。

    Args: app_client。
    """
    without_key = await app_client.get(CODES, headers={"X-Service-Key": ""})
    wrong_key = await app_client.get(CODES, headers={"X-Service-Key": "wrong"})
    assert without_key.status_code == 401
    assert wrong_key.status_code == 401


async def test_realtime_declares_no_code_of_its_own(
    app_client: httpx.AsyncClient,
) -> None:
    """验证返回的权限码列表不包含 `realtime:` 前缀项。

    Args: app_client。
    """
    response = await app_client.get(CODES)
    codes = response.json()["data"]["codes"]
    assert not [code for code in codes if code.startswith("realtime:")]
