"""验证实例接口的身份鉴权、签名防伪造与权限分档控制契约。"""

from collections.abc import Callable

import httpx
import pytest

from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_OPERATE,
    PERM_VIEW,
)
from opcua_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

INSTANCES = f"{API_PREFIX}/instances"  # 实例资源路径
UNAUTHORIZED = 401  # 未认证状态码
FORBIDDEN = 403  # 无权限状态码
OK = 200  # 成功状态码
CREATED = 201  # 已创建状态码


def _payload(name: str) -> dict[str, object]:
    """构造创建实例的请求体。

    Args: name。
    """
    return {
        "name": name,
        "namespace_uri": f"urn:test:{name}",
        "security_policies": ["NoSecurity"],
    }


@pytest.mark.usefixtures("clean_tables")
async def test_missing_identity_headers_are_rejected(
    client: httpx.AsyncClient,
) -> None:
    """验证缺少身份头时返回 401 拒绝访问。

    Args: client。
    """
    response = await client.get(INSTANCES)
    assert response.status_code == UNAUTHORIZED
    assert response.json()["data"] is None


@pytest.mark.usefixtures("clean_tables")
async def test_forged_signature_is_rejected(
    client: httpx.AsyncClient, sign_headers: Callable[..., dict[str, str]]
) -> None:
    """验证篡改签名后请求返回 401 拒绝访问。

    Args: client, sign_headers。
    """
    headers = sign_headers(PERM_VIEW, PERM_OPERATE, PERM_MANAGE)
    signature = headers["X-Auth-Sig"]
    headers["X-Auth-Sig"] = (
        "1" if signature.startswith("0") else "0"
    ) + signature[1:]
    assert headers["X-Auth-Sig"] != signature
    response = await client.get(INSTANCES, headers=headers)
    assert response.status_code == UNAUTHORIZED


@pytest.mark.usefixtures("clean_tables")
async def test_tampered_permissions_are_rejected(
    client: httpx.AsyncClient, sign_headers: Callable[..., dict[str, str]]
) -> None:
    """验证篡改权限头导致签名不匹配时返回 401。

    Args: client, sign_headers。
    """
    weak = sign_headers(PERM_VIEW)
    strong = sign_headers(PERM_VIEW, PERM_MANAGE)
    weak["X-Auth-Permissions"] = strong["X-Auth-Permissions"]
    response = await client.post(
        INSTANCES, json=_payload("forged"), headers=weak
    )
    assert response.status_code == UNAUTHORIZED


@pytest.mark.usefixtures("clean_tables")
async def test_truncated_permission_header_is_rejected(
    client: httpx.AsyncClient, sign_headers: Callable[..., dict[str, str]]
) -> None:
    """验证权限头被截断时返回 401 拒绝访问。

    Args: client, sign_headers。
    """
    headers = sign_headers(PERM_VIEW)
    headers["X-Auth-Permissions-Truncated"] = "1"
    response = await client.get(INSTANCES, headers=headers)
    assert response.status_code == UNAUTHORIZED


@pytest.mark.usefixtures("clean_tables")
async def test_view_cannot_create_instance(
    client: httpx.AsyncClient, sign_headers: Callable[..., dict[str, str]]
) -> None:
    """验证仅具只读权限无法创建实例。

    Args: client, sign_headers。
    """
    response = await client.post(
        INSTANCES, json=_payload("viewer"), headers=sign_headers(PERM_VIEW)
    )
    assert response.status_code == FORBIDDEN


@pytest.mark.usefixtures("clean_tables")
async def test_operate_cannot_create_instance(
    client: httpx.AsyncClient, sign_headers: Callable[..., dict[str, str]]
) -> None:
    """验证仅具启停权限无法创建实例。

    Args: client, sign_headers。
    """
    response = await client.post(
        INSTANCES, json=_payload("operator"), headers=sign_headers(PERM_OPERATE)
    )
    assert response.status_code == FORBIDDEN


@pytest.mark.usefixtures("clean_tables")
async def test_manage_can_create_instance(
    client: httpx.AsyncClient,
    sign_headers: Callable[..., dict[str, str]],
) -> None:
    """验证管理权限可以创建实例。

    Args: client, sign_headers。
    """
    response = await client.post(
        INSTANCES, json=_payload("manager"), headers=sign_headers(PERM_MANAGE)
    )
    assert response.status_code == CREATED
    assert response.json()["data"]["name"] == "manager"


@pytest.mark.usefixtures("clean_tables")
async def test_view_can_list_instances(
    client: httpx.AsyncClient, sign_headers: Callable[..., dict[str, str]]
) -> None:
    """验证只读权限可以查询实例列表。

    Args: client, sign_headers。
    """
    response = await client.get(INSTANCES, headers=sign_headers(PERM_VIEW))
    assert response.status_code == OK
    assert isinstance(response.json()["data"]["items"], list)


@pytest.mark.usefixtures("clean_tables")
async def test_manage_alone_cannot_start_instance(
    client: httpx.AsyncClient,
    sign_headers: Callable[..., dict[str, str]],
) -> None:
    """验证仅具管理权限无法启动实例。

    Args: client, sign_headers。
    """
    created = await client.post(
        INSTANCES, json=_payload("split"), headers=sign_headers(PERM_MANAGE)
    )
    instance_id = created.json()["data"]["id"]
    response = await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=sign_headers(PERM_MANAGE)
    )
    assert response.status_code == FORBIDDEN
