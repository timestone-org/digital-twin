"""验证节点增删改查、实例重启与签名身份头边界行为。"""

from collections.abc import Callable
from typing import Any

import httpx
import pytest

from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_OPERATE,
    PERM_VIEW,
)
from opcua_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

INSTANCES = f"{API_PREFIX}/instances"  # 实例管理接口路径
OK = 200  # 成功状态码
CREATED = 201  # 创建成功状态码
NO_CONTENT = 204  # 无内容响应状态码
UNAUTHORIZED = 401  # 未授权状态码

Headers = Callable[..., dict[str, str]]


async def _instance(client: httpx.AsyncClient, headers: Headers) -> str:
    """创建测试实例并返回实例标识。Args: client, headers。"""
    response = await client.post(
        INSTANCES,
        json={
            "name": "life-host",
            "namespace_uri": "urn:test:life",
            "security_policies": ["NoSecurity"],
        },
        headers=headers(PERM_MANAGE),
    )
    return str(response.json()["data"]["id"])


async def _node(
    client: httpx.AsyncClient, headers: Headers, instance_id: str, ident: str
) -> dict[str, Any]:
    """在指定实例下创建测试节点。Args: client, headers, instance_id, ident。"""
    response = await client.post(
        f"{INSTANCES}/{instance_id}/nodes",
        json={
            "identifier": ident,
            "browse_name": ident,
            "data_type": "double",
            "initial_value": 1.0,
            "access_level": 3,
        },
        headers=headers(PERM_MANAGE),
    )
    assert response.status_code == CREATED, response.text
    return dict(response.json()["data"]["node"])


@pytest.mark.usefixtures("clean_tables")
async def test_nodes_are_listed_with_paging_and_search(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证节点列表接口支持分页与关键字检索。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    await _node(client, sign_headers, instance_id, "Alpha")
    await _node(client, sign_headers, instance_id, "Beta")

    listed = await client.get(
        f"{INSTANCES}/{instance_id}/nodes", headers=sign_headers(PERM_VIEW)
    )
    assert listed.json()["data"]["total"] == 2

    filtered = await client.get(
        f"{INSTANCES}/{instance_id}/nodes",
        params={"q": "alph"},
        headers=sign_headers(PERM_VIEW),
    )
    assert filtered.json()["data"]["total"] == 1


@pytest.mark.usefixtures("clean_tables")
async def test_updating_browse_name_reports_pending_when_running(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证运行中修改浏览名会返回待重启字段。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id, "Renameable")
    await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=sign_headers(PERM_OPERATE)
    )
    response = await client.put(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}",
        json={"browse_name": "NewName"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == OK
    assert response.json()["data"]["pending_fields"] == ["browse_name"]


@pytest.mark.usefixtures("clean_tables")
async def test_updating_a_stopped_instance_reports_no_pending(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证停止态实例修改节点不返回待重启字段。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id, "Quiet")
    response = await client.put(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}",
        json={"browse_name": "AlsoQuiet"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.json()["data"]["pending_fields"] == []


@pytest.mark.usefixtures("clean_tables")
async def test_updating_only_the_description_changes_nothing_pending(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证运行中仅修改节点描述不触发待重启字段。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id, "Described")
    await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=sign_headers(PERM_OPERATE)
    )
    response = await client.put(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}",
        json={"description": "说明"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.json()["data"]["pending_fields"] == []


@pytest.mark.usefixtures("clean_tables")
async def test_node_can_be_deleted(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证删除节点返回 204 并减少列表总数。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id, "Doomed")
    response = await client.delete(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}",
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == NO_CONTENT
    listed = await client.get(
        f"{INSTANCES}/{instance_id}/nodes", headers=sign_headers(PERM_VIEW)
    )
    assert listed.json()["data"]["total"] == 0


@pytest.mark.usefixtures("clean_tables")
async def test_restart_clears_pending_restart(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证重启实例后清除待重启标记。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    await _node(client, sign_headers, instance_id, "Restarted")
    await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=sign_headers(PERM_OPERATE)
    )
    await client.put(
        f"{INSTANCES}/{instance_id}",
        json={"namespace_uri": "urn:test:life2"},
        headers=sign_headers(PERM_MANAGE),
    )
    restarted = await client.post(
        f"{INSTANCES}/{instance_id}:restart",
        headers=sign_headers(PERM_OPERATE),
    )
    assert restarted.status_code == OK
    detail = await client.get(
        f"{INSTANCES}/{instance_id}", headers=sign_headers(PERM_VIEW)
    )
    assert detail.json()["data"]["has_pending_restart"] is False


@pytest.mark.usefixtures("clean_tables")
async def test_instances_can_be_searched(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证实例列表支持关键字过滤。Args: client, sign_headers。"""
    await _instance(client, sign_headers)
    filtered = await client.get(
        INSTANCES, params={"q": "life"}, headers=sign_headers(PERM_VIEW)
    )
    assert filtered.json()["data"]["total"] == 1


@pytest.mark.usefixtures("clean_tables")
async def test_expired_identity_header_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证过期的身份头请求被拒绝。Args: client, sign_headers。"""
    headers = sign_headers(PERM_VIEW)
    headers["X-Auth-Exp"] = "1"
    response = await client.get(INSTANCES, headers=headers)
    assert response.status_code == UNAUTHORIZED


@pytest.mark.usefixtures("clean_tables")
async def test_non_integer_expiry_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证过期时间为非整数的身份头被拒绝。Args: client, sign_headers。"""
    headers = sign_headers(PERM_VIEW)
    headers["X-Auth-Exp"] = "not-a-number"
    response = await client.get(INSTANCES, headers=headers)
    assert response.status_code == UNAUTHORIZED


@pytest.mark.usefixtures("clean_tables")
async def test_non_uuid_subject_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证主体标识不是合法 UUID 的身份头被拒绝。Args: client, sign_headers。"""
    headers = sign_headers(PERM_VIEW, user_id=None)
    headers["X-Auth-User-Id"] = "not-a-uuid"
    response = await client.get(INSTANCES, headers=headers)
    assert response.status_code == UNAUTHORIZED
