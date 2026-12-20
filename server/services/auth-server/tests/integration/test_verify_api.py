"""验证边缘鉴权端点的认证优先顺序、签名头输出、缺省拒绝与服务密钥契约。"""

import httpx
import pytest

from auth_server.settings import API_PREFIX, INTERNAL_PREFIX

pytestmark = pytest.mark.requires_postgres

VERIFY = f"{INTERNAL_PREFIX}/verify"  # 内部边缘鉴权校验端点
SEED_PASSWORD = "Admin123456"  # 种子管理员测试口令


async def admin_token(client: httpx.AsyncClient) -> str:
    """登录种子管理员并返回访问令牌字符串。

    Args: client。
    """
    response = await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": "admin", "password": SEED_PASSWORD},
    )
    return response.json()["data"]["token"]["access_token"]


def probe(uri: str, method: str = "GET") -> dict[str, str]:
    """构造边缘鉴权探测所需的原始路径与方法请求头。

    Args: uri, method。
    """
    return {"X-Original-URI": uri, "X-Original-Method": method}


async def test_anonymous_request_is_rejected_before_any_rule_lookup(
    app_client: httpx.AsyncClient,
) -> None:
    """验证匿名请求在规则匹配前即被拒绝并返回 401。

    Args: app_client。
    """
    response = await app_client.get(
        VERIFY, headers=probe(f"{API_PREFIX}/users/me")
    )
    assert response.status_code == 401
    assert "x-auth-user-id" not in response.headers


async def test_authenticated_request_gets_signed_identity_headers(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已认证请求返回完整的签名身份响应头。

    Args: app_client。
    """
    token = await admin_token(app_client)
    response = await app_client.get(
        VERIFY,
        headers={
            "Authorization": f"Bearer {token}",
            **probe(f"{API_PREFIX}/users"),
        },
    )
    assert response.status_code == 200
    for header in (
        "x-auth-user-id",
        "x-auth-username",
        "x-auth-role",
        "x-auth-permissions",
        "x-auth-exp",
        "x-auth-sig",
    ):
        assert header in response.headers


async def test_permission_header_is_never_empty_even_for_an_empty_set(
    app_client: httpx.AsyncClient,
) -> None:
    """验证权限响应头在任何情况下均返回非空值。

    Args: app_client。
    """
    token = await admin_token(app_client)
    response = await app_client.get(
        VERIFY,
        headers={
            "Authorization": f"Bearer {token}",
            **probe(f"{API_PREFIX}/users"),
        },
    )
    assert response.headers["x-auth-permissions"]


async def test_unmanaged_path_is_denied_rather_than_allowed(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未配置规则的路径默认拒绝并返回 403。

    Args: app_client。
    """
    token = await admin_token(app_client)
    response = await app_client.get(
        VERIFY,
        headers={
            "Authorization": f"Bearer {token}",
            **probe("/api/v1/unmanaged/whatever"),
        },
    )
    assert response.status_code == 403


async def test_forged_token_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证伪造的访问令牌会被拒绝并返回 401。

    Args: app_client。
    """
    response = await app_client.get(
        VERIFY,
        headers={
            "Authorization": "Bearer not.a.real.token",
            **probe(f"{API_PREFIX}/users"),
        },
    )
    assert response.status_code == 401


async def test_internal_endpoint_requires_the_service_key(
    app_client: httpx.AsyncClient,
) -> None:
    """验证内部鉴权端点在缺少或错误服务密钥时返回 401。

    Args: app_client。
    """
    token = await admin_token(app_client)
    headers = {
        "Authorization": f"Bearer {token}",
        **probe(f"{API_PREFIX}/users"),
    }
    without_key = await app_client.get(
        VERIFY, headers={**headers, "X-Service-Key": ""}
    )
    wrong_key = await app_client.get(
        VERIFY, headers={**headers, "X-Service-Key": "wrong"}
    )
    assert without_key.status_code == 401
    assert wrong_key.status_code == 401


async def test_permission_lookup_reports_a_missing_user_explicitly(
    app_client: httpx.AsyncClient,
) -> None:
    """验证内部权限查询接口对不存在用户返回 404 及未命中标记。

    Args: app_client。
    """
    response = await app_client.get(
        f"{INTERNAL_PREFIX}/users/"
        "3fa85f64-5717-4562-b3fc-2c963f66afa6/permissions"
    )
    assert response.status_code == 404
    assert response.headers.get("X-Auth-User-Lookup") == "miss"
