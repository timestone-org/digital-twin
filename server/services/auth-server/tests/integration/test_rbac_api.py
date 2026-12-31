"""验证权限校验与授权不变式的集成测试，覆盖越权、提权与自锁防护。"""

import httpx
import pytest

from auth_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

SEED_PASSWORD = "Admin123456"  # 种子管理员测试口令
VIEWER_PASSWORD = "Viewer123456"  # 只读测试账号口令


async def admin_headers(client: httpx.AsyncClient) -> dict[str, str]:
    """登录种子管理员并返回携带访问令牌的请求头。

    Args: client。
    """
    response = await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": "admin", "password": SEED_PASSWORD},
    )
    token = response.json()["data"]["token"]["access_token"]
    return {"Authorization": f"Bearer {token}"}


async def role_id(client: httpx.AsyncClient, name: str) -> str:
    """按角色名称查询并返回对应的角色标识。

    Args: client, name。
    """
    response = await client.get(
        f"{API_PREFIX}/roles?q={name}", headers=await admin_headers(client)
    )
    return next(
        item["id"]
        for item in response.json()["data"]["items"]
        if item["name"] == name
    )


async def make_viewer(
    client: httpx.AsyncClient, username: str
) -> dict[str, str]:
    """创建只读测试账号并返回携带其访问令牌的请求头。

    Args: client, username。
    """
    created = await client.post(
        f"{API_PREFIX}/users",
        headers=await admin_headers(client),
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": VIEWER_PASSWORD,
            "role_id": await role_id(client, "viewer"),
        },
    )
    assert created.status_code == 201, created.text
    token = (
        await client.post(
            f"{API_PREFIX}/sessions",
            json={"username": username, "password": VIEWER_PASSWORD},
        )
    ).json()["data"]["token"]["access_token"]
    return {"Authorization": f"Bearer {token}"}


async def test_request_without_a_token_is_401(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未携带认证令牌的请求返回 401。

    Args: app_client。
    """
    response = await app_client.get(f"{API_PREFIX}/users")
    assert response.status_code == 401


async def test_viewer_can_read_users_but_not_create_them(
    app_client: httpx.AsyncClient,
) -> None:
    """验证只读账号可查询用户列表但无法创建用户。

    Args: app_client。
    """
    headers = await make_viewer(app_client, "viewer-read")
    assert (
        await app_client.get(f"{API_PREFIX}/users", headers=headers)
    ).status_code == 200
    denied = await app_client.post(
        f"{API_PREFIX}/users",
        headers=headers,
        json={
            "username": "sneaky",
            "email": "s@example.com",
            "password": "Passw0rd12",
            "role_id": await role_id(app_client, "admin"),
        },
    )
    assert denied.status_code == 403
    assert denied.json()["code"] == 40106


async def test_viewer_reaches_own_profile_without_any_permission_code(
    app_client: httpx.AsyncClient,
) -> None:
    """验证只读账号无需额外权限码即可访问个人资料。

    Args: app_client。
    """
    headers = await make_viewer(app_client, "viewer-self")
    response = await app_client.get(f"{API_PREFIX}/users/me", headers=headers)
    assert response.status_code == 200
    assert response.json()["data"]["username"] == "viewer-self"


async def test_viewer_cannot_assign_roles(
    app_client: httpx.AsyncClient,
) -> None:
    """验证只读账号无法为自身或他人分配角色。

    Args: app_client。
    """
    headers = await make_viewer(app_client, "viewer-grant")
    me = (
        await app_client.get(f"{API_PREFIX}/users/me", headers=headers)
    ).json()["data"]
    response = await app_client.post(
        f"{API_PREFIX}/users/{me['id']}:assign-role",
        headers=headers,
        json={"role_id": await role_id(app_client, "admin")},
    )
    assert response.status_code == 403


async def test_builtin_role_permissions_cannot_be_rewritten(
    app_client: httpx.AsyncClient,
) -> None:
    """验证内置角色的权限集合不允许被覆写。

    Args: app_client。
    """
    headers = await admin_headers(app_client)
    response = await app_client.put(
        f"{API_PREFIX}/roles/{await role_id(app_client, 'viewer')}"
        "/permissions",
        headers=headers,
        json={"codes": []},
    )
    assert response.status_code == 400
    assert response.json()["code"] == 40110


async def test_builtin_role_cannot_be_renamed_or_deleted(
    app_client: httpx.AsyncClient,
) -> None:
    """验证内置角色不允许被重命名或删除。

    Args: app_client。
    """
    headers = await admin_headers(app_client)
    target = await role_id(app_client, "viewer")
    renamed = await app_client.patch(
        f"{API_PREFIX}/roles/{target}",
        headers=headers,
        json={"name": "viewer2"},
    )
    deleted = await app_client.delete(
        f"{API_PREFIX}/roles/{target}", headers=headers
    )
    assert renamed.status_code == 400
    assert deleted.status_code == 400


async def test_builtin_role_description_stays_editable(
    app_client: httpx.AsyncClient,
) -> None:
    """验证内置角色的描述信息保持可编辑。

    Args: app_client。
    """
    headers = await admin_headers(app_client)
    response = await app_client.patch(
        f"{API_PREFIX}/roles/{await role_id(app_client, 'viewer')}",
        headers=headers,
        json={"description": "只读账号"},
    )
    assert response.status_code == 200


async def test_role_cannot_be_granted_codes_the_operator_lacks(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建角色时不允许授予操作者自身未持有的权限码。

    Args: app_client。
    """
    headers = await make_viewer(app_client, "viewer-escalate")
    response = await app_client.post(
        f"{API_PREFIX}/roles",
        headers=headers,
        json={"name": "sneaky_role", "codes": ["user:grant"]},
    )
    assert response.status_code == 403


async def test_unknown_permission_code_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建角色时传入未知权限码会被拒绝。

    Args: app_client。
    """
    headers = await admin_headers(app_client)
    response = await app_client.post(
        f"{API_PREFIX}/roles",
        headers=headers,
        json={"name": "bogus_role", "codes": ["not:a:code"]},
    )
    assert response.status_code == 400
    assert response.json()["details"][0]["code"] == "unknown_permission_code"


async def test_admin_cannot_delete_itself(
    app_client: httpx.AsyncClient,
) -> None:
    """验证管理员账号不允许删除自身。

    Args: app_client。
    """
    headers = await admin_headers(app_client)
    me = (
        await app_client.get(f"{API_PREFIX}/users/me", headers=headers)
    ).json()["data"]
    response = await app_client.delete(
        f"{API_PREFIX}/users/{me['id']}", headers=headers
    )
    assert response.status_code == 400
    assert response.json()["code"] == 40109


async def test_missing_user_is_404_not_500(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的用户返回 404。

    Args: app_client。
    """
    headers = await admin_headers(app_client)
    response = await app_client.get(
        f"{API_PREFIX}/users/3fa85f64-5717-4562-b3fc-2c963f66afa6",
        headers=headers,
    )
    assert response.status_code == 404


async def test_permission_catalog_is_readable_and_grouped(
    app_client: httpx.AsyncClient,
) -> None:
    """验证权限目录接口返回完整的分组集合且每项包含类型。

    Args: app_client。
    """
    headers = await admin_headers(app_client)
    body = (
        await app_client.get(f"{API_PREFIX}/permissions", headers=headers)
    ).json()["data"]
    assert {group["code"] for group in body["groups"]} == {
        "user",
        "system",
        "hvac",
        "opcua",
        "dashboard",
        "collect",
        "assistant",
        "asset",
        "dataset",
        "formula",
        "modeling",
        "knowledge",
        "llm",
        "report",
        "hierarchy",
    }
    assert all(item["kind"] for item in body["items"])
