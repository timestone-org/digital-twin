"""验证 API 密钥签发、认证、权限边界与即时吊销契约的集成测试。"""

import httpx
import pytest

from auth_server.settings import API_PREFIX, INTERNAL_PREFIX

pytestmark = pytest.mark.requires_postgres

KEYS = f"{API_PREFIX}/api-keys"  # 密钥管理接口路径
VERIFY = f"{INTERNAL_PREFIX}/verify"  # 内部边缘校验路径
SEED_PASSWORD = "Admin123456"  # 种子管理员口令
VIEWER_PASSWORD = "Viewer123456"  # 测试查看者口令


async def admin_headers(client: httpx.AsyncClient) -> dict[str, str]:
    """登录管理员账号并返回携带访问令牌的请求头。

    Args: client。
    """
    response = await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": "admin", "password": SEED_PASSWORD},
    )
    token = response.json()["data"]["token"]["access_token"]
    return {"Authorization": f"Bearer {token}"}


async def admin_user_id(client: httpx.AsyncClient) -> str:
    """获取种子管理员账号的用户标识。

    Args: client。
    """
    response = await client.get(
        f"{API_PREFIX}/users/me", headers=await admin_headers(client)
    )
    return response.json()["data"]["id"]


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


async def make_viewer(client: httpx.AsyncClient, username: str) -> str:
    """创建查看者角色账号并返回其用户标识。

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
    return created.json()["data"]["id"]


async def issue_key(
    client: httpx.AsyncClient, *, user_id: str, name: str = "第三方系统"
) -> dict[str, object]:
    """为指定用户签发长期 API 密钥并返回响应数据。

    Args: client, user_id, name。
    """
    response = await client.post(
        KEYS,
        headers=await admin_headers(client),
        json={"user_id": user_id, "name": name, "expires_in_days": None},
    )
    assert response.status_code == 201, response.text
    data = response.json()["data"]
    assert isinstance(data, dict)
    return data


def probe(uri: str, method: str = "GET") -> dict[str, str]:
    """构造边缘校验请求所需的原始 URI 与方法头。

    Args: uri, method。
    """
    return {"X-Original-URI": uri, "X-Original-Method": method}


async def test_an_issued_key_authenticates_at_the_edge(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新签发的 API 密钥可通过边缘鉴权并传递所属用户身份。

    Args: app_client。
    """
    issued = await issue_key(
        app_client, user_id=await admin_user_id(app_client)
    )
    response = await app_client.get(
        VERIFY,
        headers={
            "Authorization": f"Bearer {issued['secret']}",
            **probe(f"{API_PREFIX}/users"),
        },
    )
    assert response.status_code == 200
    assert response.headers["x-auth-user-id"] == await admin_user_id(app_client)
    assert response.headers["x-auth-permissions"]


async def test_the_plaintext_is_never_readable_again(
    app_client: httpx.AsyncClient,
) -> None:
    """验证密钥列表仅暴露前缀而不回传明文密钥。

    Args: app_client。
    """
    issued = await issue_key(
        app_client, user_id=await admin_user_id(app_client)
    )
    listed = await app_client.get(KEYS, headers=await admin_headers(app_client))
    assert listed.status_code == 200
    body = listed.text
    assert str(issued["secret"]) not in body
    api_key = issued["api_key"]
    assert isinstance(api_key, dict)
    assert str(api_key["prefix"]) in body


async def test_revocation_takes_effect_immediately(
    app_client: httpx.AsyncClient,
) -> None:
    """验证密钥吊销后在后续鉴权请求中立即失效。

    Args: app_client。
    """
    issued = await issue_key(
        app_client, user_id=await admin_user_id(app_client)
    )
    api_key = issued["api_key"]
    assert isinstance(api_key, dict)
    headers = {
        "Authorization": f"Bearer {issued['secret']}",
        **probe(f"{API_PREFIX}/users"),
    }
    assert (await app_client.get(VERIFY, headers=headers)).status_code == 200

    revoked = await app_client.post(
        f"{KEYS}/{api_key['id']}:revoke",
        headers=await admin_headers(app_client),
    )
    assert revoked.status_code == 200
    assert revoked.json()["data"]["is_active"] is False

    after = await app_client.get(VERIFY, headers=headers)
    assert after.status_code == 401


async def test_revoking_twice_is_harmless(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复吊销同一密钥具有幂等性且保留首次吊销时间。

    Args: app_client。
    """
    issued = await issue_key(
        app_client, user_id=await admin_user_id(app_client)
    )
    api_key = issued["api_key"]
    assert isinstance(api_key, dict)
    url = f"{KEYS}/{api_key['id']}:revoke"
    first = await app_client.post(url, headers=await admin_headers(app_client))
    second = await app_client.post(url, headers=await admin_headers(app_client))
    assert first.status_code == 200
    assert second.status_code == 200
    assert (
        first.json()["data"]["revoked_at"]
        == second.json()["data"]["revoked_at"]
    )


async def test_a_wrong_secret_under_a_real_prefix_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证使用真实前缀但秘密部分不匹配的密钥被拒绝。

    Args: app_client。
    """
    issued = await issue_key(
        app_client, user_id=await admin_user_id(app_client)
    )
    api_key = issued["api_key"]
    assert isinstance(api_key, dict)
    forged = f"dtk_{api_key['prefix']}_definitely-not-the-real-secret"
    response = await app_client.get(
        VERIFY,
        headers={
            "Authorization": f"Bearer {forged}",
            **probe(f"{API_PREFIX}/users"),
        },
    )
    assert response.status_code == 401


async def test_a_malformed_key_is_rejected_like_any_other_bad_credential(
    app_client: httpx.AsyncClient,
) -> None:
    """验证格式非法的密钥被边缘鉴权拒绝。

    Args: app_client。
    """
    response = await app_client.get(
        VERIFY,
        headers={
            "Authorization": "Bearer dtk_only-two-parts",
            **probe(f"{API_PREFIX}/users"),
        },
    )
    assert response.status_code == 401


async def test_issuing_for_an_account_that_does_not_exist_is_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证为不存在的账号签发密钥返回 404。

    Args: app_client。
    """
    response = await app_client.post(
        KEYS,
        headers=await admin_headers(app_client),
        json={
            "user_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
            "name": "无主",
            "expires_in_days": 30,
        },
    )
    assert response.status_code == 404


async def test_revoking_a_key_that_does_not_exist_is_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证吊销不存在的密钥返回 404。

    Args: app_client。
    """
    response = await app_client.post(
        f"{KEYS}/3fa85f64-5717-4562-b3fc-2c963f66afa6:revoke",
        headers=await admin_headers(app_client),
    )
    assert response.status_code == 404


async def test_a_key_cannot_reach_the_account_management_face(
    app_client: httpx.AsyncClient,
) -> None:
    """验证 API 密钥无法直接访问账号管理接口。

    Args: app_client。
    """
    issued = await issue_key(
        app_client, user_id=await admin_user_id(app_client)
    )
    response = await app_client.get(
        f"{API_PREFIX}/users",
        headers={"Authorization": f"Bearer {issued['secret']}"},
    )
    assert response.status_code == 401


async def test_a_key_for_a_disabled_account_stops_working(
    app_client: httpx.AsyncClient,
) -> None:
    """验证所属账号停用后对应密钥立即无法通过鉴权。

    Args: app_client。
    """
    viewer_id = await make_viewer(app_client, "svc-disabled")
    issued = await issue_key(app_client, user_id=viewer_id)
    headers = {
        "Authorization": f"Bearer {issued['secret']}",
        **probe(f"{API_PREFIX}/users"),
    }
    assert (await app_client.get(VERIFY, headers=headers)).status_code == 200

    disabled = await app_client.post(
        f"{API_PREFIX}/users/{viewer_id}:deactivate",
        headers=await admin_headers(app_client),
    )
    assert disabled.status_code == 200
    assert (await app_client.get(VERIFY, headers=headers)).status_code == 401


async def test_viewer_forecasts_shutdown_loss_but_cannot_publish(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查看者可执行停机损失试算但无权发布模型点位。

    Args: app_client。
    """
    viewer = await make_viewer(app_client, "hvac-viewer")
    key = await issue_key(app_client, user_id=viewer)
    credentials = {"Authorization": f"Bearer {key['secret']}"}
    path = "/api/v1/platform/ac-models/019bfdab-fed2-7c62-98c0-a46b33bd8bf4"
    preview = probe(path + ":predict-shutdown-loss", "POST")
    publish = probe(path + "/publication:publish", "POST")
    assert (
        await app_client.get(VERIFY, headers=credentials | preview)
    ).status_code == 200
    assert (
        await app_client.get(VERIFY, headers=credentials | publish)
    ).status_code == 403
    manager = await admin_headers(app_client)
    assert (
        await app_client.get(VERIFY, headers=manager | publish)
    ).status_code == 200


async def test_the_key_only_carries_its_owners_permissions(
    app_client: httpx.AsyncClient,
) -> None:
    """验证密钥仅继承其所属账号的权限范围。

    Args: app_client。
    """
    viewer_id = await make_viewer(app_client, "svc-scoped")
    issued = await issue_key(app_client, user_id=viewer_id)
    headers = {"Authorization": f"Bearer {issued['secret']}"}
    allowed = await app_client.get(
        VERIFY, headers={**headers, **probe(f"{API_PREFIX}/users")}
    )
    denied = await app_client.get(
        VERIFY, headers={**headers, **probe(f"{API_PREFIX}/users", "POST")}
    )
    assert allowed.status_code == 200
    assert denied.status_code == 403


async def test_issuing_for_a_higher_privileged_account_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证无管理权限的查看者令牌无法签发 API 密钥。

    Args: app_client。
    """
    viewer_id = await make_viewer(app_client, "svc-climber")
    token = (
        await app_client.post(
            f"{API_PREFIX}/sessions",
            json={"username": "svc-climber", "password": VIEWER_PASSWORD},
        )
    ).json()["data"]["token"]["access_token"]
    response = await app_client.post(
        KEYS,
        headers={"Authorization": f"Bearer {token}"},
        json={
            "user_id": viewer_id,
            "name": "自助",
            "expires_in_days": None,
        },
    )
    assert response.status_code == 403


async def test_listing_hides_revoked_keys_unless_asked(
    app_client: httpx.AsyncClient,
) -> None:
    """验证密钥列表默认隐藏已吊销项并在显式请求时包含。

    Args: app_client。
    """
    user_id = await admin_user_id(app_client)
    issued = await issue_key(app_client, user_id=user_id, name="待吊销")
    api_key = issued["api_key"]
    assert isinstance(api_key, dict)
    await app_client.post(
        f"{KEYS}/{api_key['id']}:revoke",
        headers=await admin_headers(app_client),
    )
    headers = await admin_headers(app_client)
    default = await app_client.get(f"{KEYS}?user_id={user_id}", headers=headers)
    included = await app_client.get(
        f"{KEYS}?user_id={user_id}&should_include_revoked=true", headers=headers
    )
    listed = {item["id"] for item in default.json()["data"]["items"]}
    with_revoked = {item["id"] for item in included.json()["data"]["items"]}
    assert api_key["id"] not in listed
    assert api_key["id"] in with_revoked


async def test_an_expiry_must_be_stated_explicitly(
    app_client: httpx.AsyncClient,
) -> None:
    """验证签发密钥时缺少有效期字段会被参数校验拒绝。

    Args: app_client。
    """
    response = await app_client.post(
        KEYS,
        headers=await admin_headers(app_client),
        json={"user_id": await admin_user_id(app_client), "name": "漏填"},
    )
    assert response.status_code == 400
    fields = {item["field"] for item in response.json().get("details") or []}
    assert any("expires_in_days" in field for field in fields)
