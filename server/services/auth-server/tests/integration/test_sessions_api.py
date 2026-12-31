"""验证会话管理接口的登录、刷新轮换、登出、嵌入会话与注册开关契约。"""

from datetime import timedelta

import httpx
import pytest

from auth_server.apps.auth.services import api_key_service
from auth_server.settings import API_PREFIX, INTERNAL_PREFIX

pytestmark = pytest.mark.requires_postgres

SEED_USERNAME = "admin"  # 种子管理员用户名
SEED_PASSWORD = "Admin123456"  # 种子管理员测试口令
API_KEYS = f"{API_PREFIX}/api-keys"  # API 密钥管理端点路径
EMBED_SESSION = f"{API_PREFIX}/sessions:from-api-key"  # 密钥换取嵌入会话端点
VERIFY = f"{INTERNAL_PREFIX}/verify"  # 内部边缘鉴权校验端点


async def login(
    client: httpx.AsyncClient, *, username: str, password: str
) -> httpx.Response:
    """调用登录接口并返回响应对象。

    Args: client, username, password。
    """
    return await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": username, "password": password},
    )


async def issue_admin_api_key(
    client: httpx.AsyncClient,
    *,
    expires_in_days: int | None = 30,
    user_id: str | None = None,
) -> tuple[dict[str, object], dict[str, str]]:
    """用种子管理员签发测试 API 密钥并返回响应数据与管理请求头。

    Args: client, expires_in_days, user_id。
    """
    logged_in = (
        await login(client, username=SEED_USERNAME, password=SEED_PASSWORD)
    ).json()["data"]
    headers = {
        "Authorization": (f"Bearer {logged_in['token']['access_token']}")
    }
    response = await client.post(
        API_KEYS,
        headers=headers,
        json={
            "user_id": user_id or logged_in["user"]["id"],
            "name": "嵌入测试",
            "expires_in_days": expires_in_days,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["data"], headers


async def exchange_api_key(
    client: httpx.AsyncClient, secret: object
) -> httpx.Response:
    """使用请求头中的 API 密钥交换嵌入会话令牌。

    Args: client, secret。
    """
    return await client.post(
        EMBED_SESSION, headers={"Authorization": f"Bearer {secret}"}
    )


async def test_login_returns_201_with_tokens_and_permissions(
    app_client: httpx.AsyncClient,
) -> None:
    """验证登录成功返回 201、令牌信息和用户权限列表。

    Args: app_client。
    """
    response = await login(
        app_client, username=SEED_USERNAME, password=SEED_PASSWORD
    )
    body = response.json()
    assert response.status_code == 201
    assert body["code"] == 0
    assert body["data"]["token"]["token_type"] == "bearer"
    assert "user:view" in body["data"]["user"]["permissions"]


async def test_login_never_returns_the_password_hash(
    app_client: httpx.AsyncClient,
) -> None:
    """验证登录响应不包含口令散列字段。

    Args: app_client。
    """
    response = await login(
        app_client, username=SEED_USERNAME, password=SEED_PASSWORD
    )
    assert "hashed_password" not in response.text


async def test_api_key_exchange_returns_short_access_without_refresh(
    app_client: httpx.AsyncClient,
) -> None:
    """验证 API 密钥交换仅返回短期访问令牌且可通过边缘鉴权。

    Args: app_client。
    """
    issued, _ = await issue_admin_api_key(app_client)
    response = await exchange_api_key(app_client, issued["secret"])
    body = response.json()["data"]
    token = body["token"]
    assert response.status_code == 200
    assert set(token) == {"access_token", "token_type", "expires_in_s"}
    assert token["expires_in_s"] == 300
    assert body["user"]["id"] == issued["api_key"]["user_id"]

    verified = await app_client.get(
        VERIFY,
        headers={
            "Authorization": f"Bearer {token['access_token']}",
            "X-Original-URI": "/api/v1/platform/dashboards",
            "X-Original-Method": "GET",
        },
    )
    assert verified.status_code == 200


async def test_api_key_exchange_rejects_missing_malformed_and_jwt_credentials(
    app_client: httpx.AsyncClient,
) -> None:
    """验证嵌入会话接口拒绝缺失、格式错误及 JWT 类型的凭据。

    Args: app_client。
    """
    admin = await login(
        app_client, username=SEED_USERNAME, password=SEED_PASSWORD
    )
    jwt_token = admin.json()["data"]["token"]["access_token"]
    missing = await app_client.post(EMBED_SESSION)
    malformed = await exchange_api_key(app_client, "dtk_bad")
    jwt = await exchange_api_key(app_client, jwt_token)
    assert [missing.status_code, malformed.status_code, jwt.status_code] == [
        401,
        401,
        401,
    ]


async def test_api_key_exchange_ignores_query_and_body_credentials(
    app_client: httpx.AsyncClient,
) -> None:
    """验证嵌入会话接口忽略查询参数与请求体中的密钥。

    Args: app_client。
    """
    issued, _ = await issue_admin_api_key(app_client)
    secret = issued["secret"]
    query = await app_client.post(EMBED_SESSION, params={"token": secret})
    body = await app_client.post(EMBED_SESSION, json={"api_key": secret})
    assert query.status_code == 401
    assert body.status_code == 401


async def test_revoked_api_key_cannot_create_an_embed_session(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已吊销的 API 密钥无法交换嵌入会话。

    Args: app_client。
    """
    issued, admin_headers = await issue_admin_api_key(app_client)
    key = issued["api_key"]
    assert isinstance(key, dict)
    revoked = await app_client.post(
        f"{API_KEYS}/{key['id']}:revoke", headers=admin_headers
    )
    response = await exchange_api_key(app_client, issued["secret"])
    assert revoked.status_code == 200
    assert response.status_code == 401


async def test_expired_api_key_cannot_create_an_embed_session(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证已过期的 API 密钥无法交换嵌入会话。

    Args: app_client, monkeypatch。
    """
    monkeypatch.setattr(
        api_key_service,
        "_expiry",
        lambda now, _days: now - timedelta(seconds=1),
    )
    issued, _ = await issue_admin_api_key(app_client, expires_in_days=1)
    response = await exchange_api_key(app_client, issued["secret"])
    assert response.status_code == 401


async def test_permanent_api_key_can_create_an_embed_session(
    app_client: httpx.AsyncClient,
) -> None:
    """验证永不过期的 API 密钥可正常交换短期嵌入会话。

    Args: app_client。
    """
    issued, _ = await issue_admin_api_key(app_client, expires_in_days=None)
    response = await exchange_api_key(app_client, issued["secret"])
    token = response.json()["data"]["token"]
    assert response.status_code == 200
    assert token["expires_in_s"] == 300
    assert "refresh_token" not in token


async def test_disabled_api_key_owner_cannot_create_an_embed_session(
    app_client: httpx.AsyncClient,
) -> None:
    """验证所属账号停用后对应的 API 密钥无法交换嵌入会话。

    Args: app_client。
    """
    _, admin_headers = await issue_admin_api_key(app_client)
    roles = await app_client.get(
        f"{API_PREFIX}/roles?q=viewer", headers=admin_headers
    )
    viewer_role = next(
        item
        for item in roles.json()["data"]["items"]
        if item["name"] == "viewer"
    )
    created = await app_client.post(
        f"{API_PREFIX}/users",
        headers=admin_headers,
        json={
            "username": "embed-disabled",
            "email": "embed-disabled@example.com",
            "password": "Viewer123456",
            "role_id": viewer_role["id"],
        },
    )
    user_id = created.json()["data"]["id"]
    issued, _ = await issue_admin_api_key(app_client, user_id=user_id)
    disabled = await app_client.post(
        f"{API_PREFIX}/users/{user_id}:deactivate", headers=admin_headers
    )
    response = await exchange_api_key(app_client, issued["secret"])
    assert disabled.status_code == 200
    assert response.status_code == 401


async def test_embed_access_is_rejected_by_both_auth_management_gates(
    app_client: httpx.AsyncClient,
) -> None:
    """验证嵌入会话令牌在直连与边缘鉴权入口均被禁止访问认证管理面。

    Args: app_client。
    """
    issued, _ = await issue_admin_api_key(app_client)
    exchanged = await exchange_api_key(app_client, issued["secret"])
    access_token = exchanged.json()["data"]["token"]["access_token"]
    authorization = {"Authorization": f"Bearer {access_token}"}

    direct = await app_client.get(f"{API_PREFIX}/users", headers=authorization)
    edge = await app_client.get(
        VERIFY,
        headers={
            **authorization,
            "X-Original-URI": f"{API_PREFIX}/users",
            "X-Original-Method": "GET",
        },
    )
    assert direct.status_code == 401
    assert edge.status_code == 401


async def test_percent_encoding_does_not_open_the_auth_surface_to_embed(
    app_client: httpx.AsyncClient,
) -> None:
    """验证百分号编码路径无法绕过嵌入会话对认证管理面的拦截。

    Args: app_client。
    """
    issued, _ = await issue_admin_api_key(app_client)
    exchanged = await exchange_api_key(app_client, issued["secret"])
    access_token = exchanged.json()["data"]["token"]["access_token"]
    edge = await app_client.get(
        VERIFY,
        headers={
            "Authorization": f"Bearer {access_token}",
            "X-Original-URI": API_PREFIX.replace("/auth", "/%61uth") + "/users",
            "X-Original-Method": "GET",
        },
    )
    assert edge.status_code == 401


async def test_wrong_password_is_401_without_revealing_which_part_failed(
    app_client: httpx.AsyncClient,
) -> None:
    """验证口令错误与用户不存在均返回相同的 401 提示文案。

    Args: app_client。
    """
    wrong = await login(
        app_client, username=SEED_USERNAME, password="Wrongpass123"
    )
    unknown = await login(
        app_client, username="nobody-here", password="Wrongpass123"
    )
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json()["message"] == unknown.json()["message"]


async def test_login_accepts_the_email_as_well(
    app_client: httpx.AsyncClient,
) -> None:
    """验证登录接口同样支持使用邮箱作为登录标识。

    Args: app_client。
    """
    response = await login(
        app_client, username="admin@example.com", password=SEED_PASSWORD
    )
    assert response.status_code == 201


async def test_refresh_rotates_both_tokens(
    app_client: httpx.AsyncClient,
) -> None:
    """验证刷新令牌接口会轮换并返回新的令牌对。

    Args: app_client。
    """
    first = (
        await login(app_client, username=SEED_USERNAME, password=SEED_PASSWORD)
    ).json()["data"]["token"]
    response = await app_client.post(
        f"{API_PREFIX}/sessions:refresh",
        json={"refresh_token": first["refresh_token"]},
    )
    second = response.json()["data"]["token"]
    assert response.status_code == 200
    assert second["refresh_token"] != first["refresh_token"]


async def test_reusing_a_rotated_refresh_token_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复使用已轮换的旧刷新令牌会被拒绝。

    Args: app_client。
    """
    token = (
        await login(app_client, username=SEED_USERNAME, password=SEED_PASSWORD)
    ).json()["data"]["token"]["refresh_token"]
    await app_client.post(
        f"{API_PREFIX}/sessions:refresh", json={"refresh_token": token}
    )
    replay = await app_client.post(
        f"{API_PREFIX}/sessions:refresh", json={"refresh_token": token}
    )
    assert replay.status_code == 401
    assert replay.json()["code"] == 40103


async def test_logout_invalidates_the_refresh_token(
    app_client: httpx.AsyncClient,
) -> None:
    """验证登出后原刷新令牌立即失效且返回 204 无响应体。

    Args: app_client。
    """
    token = (
        await login(app_client, username=SEED_USERNAME, password=SEED_PASSWORD)
    ).json()["data"]["token"]["refresh_token"]
    revoked = await app_client.post(
        f"{API_PREFIX}/sessions:revoke", json={"refresh_token": token}
    )
    assert revoked.status_code == 204
    assert not revoked.content
    after = await app_client.post(
        f"{API_PREFIX}/sessions:refresh", json={"refresh_token": token}
    )
    assert after.status_code == 401


async def test_access_token_is_not_accepted_as_a_refresh_token(
    app_client: httpx.AsyncClient,
) -> None:
    """验证访问令牌无法当作刷新令牌用于续期。

    Args: app_client。
    """
    token = (
        await login(app_client, username=SEED_USERNAME, password=SEED_PASSWORD)
    ).json()["data"]["token"]["access_token"]
    response = await app_client.post(
        f"{API_PREFIX}/sessions:refresh", json={"refresh_token": token}
    )
    assert response.status_code == 401


async def test_self_registration_is_refused_while_disabled(
    app_client: httpx.AsyncClient,
) -> None:
    """验证自助注册关闭时拒绝注册请求。

    Args: app_client。
    """
    response = await app_client.post(
        f"{API_PREFIX}/registrations",
        json={
            "username": "newbie",
            "email": "newbie@example.com",
            "password": "Passw0rd12",
        },
    )
    assert response.status_code == 403
    assert response.json()["code"] == 40112


async def test_repeated_failures_eventually_hit_the_rate_limit(
    app_client: httpx.AsyncClient,
) -> None:
    """验证连续登录失败最终触发限流并返回 429 与对应业务码。

    Args: app_client。
    """
    codes: set[tuple[int, int]] = set()
    for _ in range(12):
        response = await login(
            app_client, username="brute-target", password="Wrongpass123"
        )
        codes.add((response.status_code, response.json()["code"]))
    assert (429, 40111) in codes
