"""验证用户、角色与路由规则管理接口正常及异常路径的集成测试。"""

import httpx
import pytest

from auth_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

SEED_PASSWORD = "Admin123456"  # 种子管理员口令
NEW_PASSWORD = "Passw0rd12345"  # 新建测试用户口令


async def admin(client: httpx.AsyncClient) -> dict[str, str]:
    """登录种子管理员账号并返回认证请求头。

    Args: client。
    """
    response = await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": "admin", "password": SEED_PASSWORD},
    )
    token = response.json()["data"]["token"]["access_token"]
    return {"Authorization": f"Bearer {token}"}


async def role_id(client: httpx.AsyncClient, name: str) -> str:
    """按名称查询并返回角色标识。

    Args: client, name。
    """
    body = (
        await client.get(f"{API_PREFIX}/roles", headers=await admin(client))
    ).json()["data"]["items"]
    return next(item["id"] for item in body if item["name"] == name)


async def new_user(
    client: httpx.AsyncClient, username: str
) -> dict[str, object]:
    """创建查看者角色的测试用户并返回其数据。

    Args: client, username。
    """
    response = await client.post(
        f"{API_PREFIX}/users",
        headers=await admin(client),
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": NEW_PASSWORD,
            "role_id": await role_id(client, "viewer"),
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]


async def test_created_user_appears_in_the_list_and_detail(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建的用户可通过列表筛选、按标识查询与详情接口获取。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await new_user(app_client, "mgmt-created")
    listed = await app_client.get(
        f"{API_PREFIX}/users?q=mgmt-created", headers=headers
    )
    detail = await app_client.get(
        f"{API_PREFIX}/users/{created['id']}", headers=headers
    )
    by_id = await app_client.get(
        f"{API_PREFIX}/users", params={"q": created["id"]}, headers=headers
    )
    assert [user["id"] for user in by_id.json()["data"]["items"]] == [
        created["id"]
    ]
    assert listed.json()["data"]["total"] == 1
    assert detail.json()["data"]["username"] == "mgmt-created"


async def test_list_item_gives_direct_permission_count_not_the_codes(
    app_client: httpx.AsyncClient,
) -> None:
    """验证用户列表项仅返回直权数量而不展开权限码明细。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await new_user(app_client, "mgmt-shape")
    await app_client.put(
        f"{API_PREFIX}/users/{created['id']}/permissions",
        headers=headers,
        json={"codes": ["user:manage"]},
    )
    listed = await app_client.get(
        f"{API_PREFIX}/users?q=mgmt-shape", headers=headers
    )
    item = listed.json()["data"]["items"][0]
    assert item["direct_permission_count"] == 1
    assert "direct_permissions" not in item
    assert "permissions" not in item


async def test_duplicate_username_is_a_conflict(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建忽略大小写重复的用户名返回 409 冲突。

    Args: app_client。
    """
    await new_user(app_client, "mgmt-dup")
    again = await app_client.post(
        f"{API_PREFIX}/users",
        headers=await admin(app_client),
        json={
            "username": "MGMT-DUP",
            "email": "other@example.com",
            "password": NEW_PASSWORD,
            "role_id": await role_id(app_client, "viewer"),
        },
    )
    assert again.status_code == 409


async def test_profile_update_changes_only_the_given_fields(
    app_client: httpx.AsyncClient,
) -> None:
    """验证局部更新用户资料仅修改传入字段。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await new_user(app_client, "mgmt-update")
    response = await app_client.patch(
        f"{API_PREFIX}/users/{created['id']}",
        headers=headers,
        json={"full_name": "张三"},
    )
    body = response.json()["data"]
    assert response.status_code == 200
    assert body["full_name"] == "张三"
    assert body["email"] == created["email"]


async def test_deactivated_account_cannot_log_in_and_reactivation_restores(
    app_client: httpx.AsyncClient,
) -> None:
    """验证停用账号会阻止登录与续期且重新启用后恢复可用。

    Args: app_client。
    """
    headers = await admin(app_client)
    name = "mgmt-toggle"
    created = await new_user(app_client, name)
    original = await _login_tokens(app_client, name, NEW_PASSWORD)
    deactivated = await app_client.post(
        f"{API_PREFIX}/users/{created['id']}:deactivate", headers=headers
    )
    assert deactivated.status_code == 200
    blocked = await app_client.post(
        f"{API_PREFIX}/sessions",
        json={"username": name, "password": NEW_PASSWORD},
    )
    activated = await app_client.post(
        f"{API_PREFIX}/users/{created['id']}:activate", headers=headers
    )
    assert activated.status_code == 200
    assert blocked.status_code == 401
    assert blocked.json()["code"] == 40104
    assert (await _renew(app_client, original)).status_code == 401
    fresh = await _login_tokens(app_client, name, NEW_PASSWORD)
    assert (await _renew(app_client, fresh)).is_success


async def test_reset_password_invalidates_the_old_one(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重置口令后旧口令失效且新口令可正常登录。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await new_user(app_client, "mgmt-reset")
    response = await app_client.post(
        f"{API_PREFIX}/users/{created['id']}:reset-password",
        headers=headers,
        json={"new_password": "Rotated12345"},
    )
    old = await app_client.post(
        f"{API_PREFIX}/sessions",
        json={"username": "mgmt-reset", "password": NEW_PASSWORD},
    )
    fresh = await app_client.post(
        f"{API_PREFIX}/sessions",
        json={"username": "mgmt-reset", "password": "Rotated12345"},
    )
    assert response.status_code == 204
    assert old.status_code == 401
    assert fresh.status_code == 201


async def test_changing_own_password_requires_the_current_one(
    app_client: httpx.AsyncClient,
) -> None:
    """验证自助修改口令需校验当前口令且错密返回 400 错误。

    Args: app_client。
    """
    await new_user(app_client, "mgmt-selfpass")
    token = (
        await app_client.post(
            f"{API_PREFIX}/sessions",
            json={"username": "mgmt-selfpass", "password": NEW_PASSWORD},
        )
    ).json()["data"]["token"]["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    wrong = await app_client.post(
        f"{API_PREFIX}/users/me:change-password",
        headers=headers,
        json={
            "current_password": "Nope12345678",
            "new_password": "Another12345",
        },
    )
    right = await app_client.post(
        f"{API_PREFIX}/users/me:change-password",
        headers=headers,
        json={
            "current_password": NEW_PASSWORD,
            "new_password": "Another12345",
        },
    )
    assert wrong.status_code == 400
    assert wrong.json()["code"] == 40113
    assert right.status_code == 204


async def test_self_profile_update_persists(
    app_client: httpx.AsyncClient,
) -> None:
    """验证用户自助修改个人资料可正常保存。

    Args: app_client。
    """
    await new_user(app_client, "mgmt-selfprofile")
    token = (
        await app_client.post(
            f"{API_PREFIX}/sessions",
            json={"username": "mgmt-selfprofile", "password": NEW_PASSWORD},
        )
    ).json()["data"]["token"]["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    response = await app_client.patch(
        f"{API_PREFIX}/users/me",
        headers=headers,
        json={"full_name": "自己改的"},
    )
    assert response.json()["data"]["full_name"] == "自己改的"


async def test_deleting_a_user_makes_it_unreachable(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除用户成功且再次删除返回 404。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await new_user(app_client, "mgmt-delete")
    removed = await app_client.delete(
        f"{API_PREFIX}/users/{created['id']}", headers=headers
    )
    again = await app_client.delete(
        f"{API_PREFIX}/users/{created['id']}", headers=headers
    )
    assert removed.status_code == 204
    assert again.status_code == 404


async def test_direct_permissions_are_replaced_not_merged(
    app_client: httpx.AsyncClient,
) -> None:
    """验证更新用户直权采用整体覆盖而非增量合并。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await new_user(app_client, "mgmt-direct")
    first = await app_client.put(
        f"{API_PREFIX}/users/{created['id']}/permissions",
        headers=headers,
        json={"codes": ["user:manage", "user:delete"]},
    )
    second = await app_client.put(
        f"{API_PREFIX}/users/{created['id']}/permissions",
        headers=headers,
        json={"codes": ["user:manage"]},
    )
    assert first.json()["data"]["direct_permissions"] == [
        "user:delete",
        "user:manage",
    ]
    assert second.json()["data"]["direct_permissions"] == ["user:manage"]


async def test_assigning_a_role_updates_the_effective_permissions(
    app_client: httpx.AsyncClient,
) -> None:
    """验证改派角色后会同步更新用户的有效权限。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await new_user(app_client, "mgmt-assign")
    response = await app_client.post(
        f"{API_PREFIX}/users/{created['id']}:assign-role",
        headers=headers,
        json={"role_id": await role_id(app_client, "admin")},
    )
    body = response.json()["data"]
    assert response.status_code == 200
    assert body["role"]["name"] == "admin"
    assert "role:manage" in body["permissions"]


async def test_role_lifecycle_create_update_permissions_delete(
    app_client: httpx.AsyncClient,
) -> None:
    """验证角色的创建、修改、授权、查询与删除完整生命周期。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await app_client.post(
        f"{API_PREFIX}/roles",
        headers=headers,
        json={
            "name": "ops_engineer",
            "description": "现场运维",
            "codes": ["user:view"],
        },
    )
    role = created.json()["data"]
    renamed = await app_client.patch(
        f"{API_PREFIX}/roles/{role['id']}",
        headers=headers,
        json={"name": "ops_lead"},
    )
    granted = await app_client.put(
        f"{API_PREFIX}/roles/{role['id']}/permissions",
        headers=headers,
        json={"codes": ["user:view", "route_rule:view"]},
    )
    detail = await app_client.get(
        f"{API_PREFIX}/roles/{role['id']}", headers=headers
    )
    removed = await app_client.delete(
        f"{API_PREFIX}/roles/{role['id']}", headers=headers
    )
    assert created.status_code == 201
    assert role["permissions"] == ["user:view"]
    assert renamed.json()["data"]["name"] == "ops_lead"
    assert granted.json()["data"]["permissions"] == [
        "route_rule:view",
        "user:view",
    ]
    assert detail.status_code == 200
    assert removed.status_code == 204


async def test_role_with_users_cannot_be_deleted(
    app_client: httpx.AsyncClient,
) -> None:
    """验证仍有关联用户的角色删除时返回 409 冲突。

    Args: app_client。
    """
    headers = await admin(app_client)
    created = await app_client.post(
        f"{API_PREFIX}/roles",
        headers=headers,
        json={"name": "temp_role", "codes": []},
    )
    role = created.json()["data"]["id"]
    await app_client.post(
        f"{API_PREFIX}/users",
        headers=headers,
        json={
            "username": "mgmt-inrole",
            "email": "mgmt-inrole@example.com",
            "password": NEW_PASSWORD,
            "role_id": role,
        },
    )
    response = await app_client.delete(
        f"{API_PREFIX}/roles/{role}", headers=headers
    )
    assert response.status_code == 409


async def test_duplicate_role_name_is_a_conflict(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建重复名称的角色返回 409 冲突。

    Args: app_client。
    """
    headers = await admin(app_client)
    payload = {"name": "dup_role", "codes": []}
    await app_client.post(f"{API_PREFIX}/roles", headers=headers, json=payload)
    again = await app_client.post(
        f"{API_PREFIX}/roles", headers=headers, json=payload
    )
    assert again.status_code == 409


async def test_missing_role_is_404(app_client: httpx.AsyncClient) -> None:
    """验证查询不存在的角色返回 404。

    Args: app_client。
    """
    response = await app_client.get(
        f"{API_PREFIX}/roles/3fa85f64-5717-4562-b3fc-2c963f66afa6",
        headers=await admin(app_client),
    )
    assert response.status_code == 404


async def test_route_rule_lifecycle_and_uniqueness(
    app_client: httpx.AsyncClient,
) -> None:
    """验证路由规则的增删改查生命周期与唯一性约束。

    Args: app_client。
    """
    headers = await admin(app_client)
    payload = {
        "path_pattern": "/api/v1/platform/things*",
        "http_method": "GET",
        "permission_codes": ["user:view"],
        "priority": 100,
    }
    created = await app_client.post(
        f"{API_PREFIX}/route-rules", headers=headers, json=payload
    )
    rule = created.json()["data"]
    duplicate = await app_client.post(
        f"{API_PREFIX}/route-rules", headers=headers, json=payload
    )
    updated = await app_client.patch(
        f"{API_PREFIX}/route-rules/{rule['id']}",
        headers=headers,
        json={"priority": 120, "is_enabled": False},
    )
    detail = await app_client.get(
        f"{API_PREFIX}/route-rules/{rule['id']}", headers=headers
    )
    removed = await app_client.delete(
        f"{API_PREFIX}/route-rules/{rule['id']}", headers=headers
    )
    assert created.status_code == 201
    assert duplicate.status_code == 409
    assert updated.json()["data"]["priority"] == 120
    assert detail.json()["data"]["is_enabled"] is False
    assert removed.status_code == 204


async def test_new_rule_takes_effect_on_the_next_verify(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新增路由规则在后续边缘鉴权请求中立即生效。

    Args: app_client。
    """
    headers = await admin(app_client)
    probe = {
        "X-Original-URI": "/api/v1/unmanaged/guarded",
        "X-Original-Method": "GET",
    }
    token_headers = {**headers, **probe}
    before = await app_client.get("/internal/v1/verify", headers=token_headers)
    await app_client.post(
        f"{API_PREFIX}/route-rules",
        headers=headers,
        json={
            "path_pattern": "/api/v1/unmanaged/guarded",
            "http_method": "GET",
            "permission_codes": [],
            "priority": 200,
        },
    )
    after = await app_client.get("/internal/v1/verify", headers=token_headers)
    assert before.status_code == 403
    assert after.status_code == 200


async def test_rule_referencing_an_unknown_code_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证引用未知权限码的路由规则创建请求被拒绝。

    Args: app_client。
    """
    response = await app_client.post(
        f"{API_PREFIX}/route-rules",
        headers=await admin(app_client),
        json={
            "path_pattern": "/api/v1/platform/x",
            "http_method": "GET",
            "permission_codes": ["nope:code"],
        },
    )
    assert response.status_code == 400


async def test_route_rule_list_supports_filtering(
    app_client: httpx.AsyncClient,
) -> None:
    """验证路由规则列表支持关键词与启用状态过滤。

    Args: app_client。
    """
    headers = await admin(app_client)
    response = await app_client.get(
        f"{API_PREFIX}/route-rules?q=sessions&is_enabled=true",
        headers=headers,
    )
    items = response.json()["data"]["items"]
    assert items
    assert all("sessions" in item["path_pattern"] for item in items)


async def _login_tokens(
    client: httpx.AsyncClient, username: str, password: str
) -> dict[str, str]:
    """登录指定账号并返回令牌字典。

    Args: client, username, password。
    """
    signed = await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": username, "password": password},
    )
    assert signed.status_code == httpx.codes.CREATED
    return signed.json()["data"]["token"]


async def _renew(
    client: httpx.AsyncClient, tokens: dict[str, str]
) -> httpx.Response:
    """使用刷新令牌发起会话续期请求。

    Args: client, tokens。
    """
    return await client.post(
        f"{API_PREFIX}/sessions:refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )


@pytest.mark.parametrize("is_admin_reset", [False, True], ids=["self", "admin"])
async def test_password_change_ends_only_the_target_refresh_sessions(
    app_client: httpx.AsyncClient, is_admin_reset: bool
) -> None:
    """验证修改或重置口令仅撤销目标用户的历史刷新会话。

    Args: app_client, is_admin_reset。
    """
    name = "renewal-admin-target" if is_admin_reset else "renewal-self-target"
    user = await new_user(app_client, name)
    first = await _login_tokens(app_client, name, NEW_PASSWORD)
    second = await _login_tokens(app_client, name, NEW_PASSWORD)
    control = await _login_tokens(app_client, "admin", SEED_PASSWORD)
    new_pass = "ChangedForTest125"
    if is_admin_reset:
        path = f"{API_PREFIX}/users/{user['id']}:reset-password"
        body = {"new_password": new_pass}
        access = control["access_token"]
    else:
        path = f"{API_PREFIX}/users/me:change-password"
        body = {"current_password": NEW_PASSWORD, "new_password": new_pass}
        access = first["access_token"]
    result = await app_client.post(
        path, json=body, headers={"Authorization": "Bearer " + access}
    )
    assert result.status_code == httpx.codes.NO_CONTENT
    for original in (first, second):
        denied = await _renew(app_client, original)
        assert denied.status_code == httpx.codes.UNAUTHORIZED
    assert (await _renew(app_client, control)).is_success
    after = await _login_tokens(app_client, name, new_pass)
    assert (await _renew(app_client, after)).is_success


async def test_unsuccessful_password_change_preserves_renewal(
    app_client: httpx.AsyncClient,
) -> None:
    """验证失败的口令修改不会使既有刷新令牌失效。

    Args: app_client。
    """
    name = "renewal-rejected-update"
    await new_user(app_client, name)
    tokens = await _login_tokens(app_client, name, NEW_PASSWORD)
    result = await app_client.post(
        f"{API_PREFIX}/users/me:change-password",
        json={
            "current_password": "WrongPassword125",
            "new_password": "ChangedForTest125",
        },
        headers={"Authorization": "Bearer " + tokens["access_token"]},
    )
    assert result.status_code == httpx.codes.BAD_REQUEST
    assert (await _renew(app_client, tokens)).is_success


async def test_two_resets_revoke_each_distinct_generation(
    app_client: httpx.AsyncClient,
) -> None:
    """验证连续重置口令会逐代撤销对应刷新会话。

    Args: app_client。
    """
    name = "renewal-two-resets"
    user = await new_user(app_client, name)
    tokens = await _login_tokens(app_client, name, NEW_PASSWORD)
    headers = await admin(app_client)
    for password in ("FirstResetFixture125", "SecondResetFixture125"):
        result = await app_client.post(
            f"{API_PREFIX}/users/{user['id']}:reset-password",
            json={"new_password": password},
            headers=headers,
        )
        assert result.status_code == httpx.codes.NO_CONTENT
        assert (
            await _renew(app_client, tokens)
        ).status_code == httpx.codes.UNAUTHORIZED
        tokens = await _login_tokens(app_client, name, password)
    assert (await _renew(app_client, tokens)).is_success
