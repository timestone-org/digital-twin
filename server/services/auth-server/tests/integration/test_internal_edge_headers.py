"""验证内部端点重新签发边缘身份头契约的集成测试。"""

import uuid

import httpx
import pytest

from auth_server.settings import API_PREFIX, INTERNAL_PREFIX, Settings
from lib.auth import SignedContext, sign_context, sign_named_context

pytestmark = pytest.mark.requires_postgres

VERIFY = f"{INTERNAL_PREFIX}/verify"  # 内部边缘校验路径
SEED_PASSWORD = "Admin123456"  # 种子管理员口令

SIGNED = (  # 必须包含的签名身份头字段
    "x-auth-user-id",
    "x-auth-username",
    "x-auth-role",
    "x-auth-permissions",
    "x-auth-exp",
    "x-auth-sig",
    "x-auth-sig-v2",
)


def reissue(user_id: str) -> str:
    """构造指定用户的内部身份头续签路径。

    Args: user_id。
    """
    return f"{INTERNAL_PREFIX}/users/{user_id}/edge-headers"


async def admin_token(client: httpx.AsyncClient) -> str:
    """登录种子管理员账号并返回访问令牌。

    Args: client。
    """
    response = await client.post(
        f"{API_PREFIX}/sessions",
        json={"username": "admin", "password": SEED_PASSWORD},
    )
    return response.json()["data"]["token"]["access_token"]


async def admin_headers(client: httpx.AsyncClient) -> httpx.Headers:
    """通过边缘鉴权接口获取管理员签名身份头。

    Args: client。
    """
    token = await admin_token(client)
    response = await client.get(
        VERIFY,
        headers={
            "Authorization": f"Bearer {token}",
            "X-Original-URI": f"{API_PREFIX}/users",
            "X-Original-Method": "GET",
        },
    )
    assert response.status_code == 200
    return response.headers


async def test_reissued_headers_carry_the_same_identity(
    app_client: httpx.AsyncClient,
) -> None:
    """验证续签响应携带完整签名头且保持用户身份与权限不变。

    Args: app_client。
    """
    first = await admin_headers(app_client)

    response = await app_client.get(reissue(first["x-auth-user-id"]))

    assert response.status_code == 200
    for header in SIGNED:
        assert header in response.headers
    assert response.headers["x-auth-user-id"] == first["x-auth-user-id"]
    assert response.headers["x-auth-permissions"] == first["x-auth-permissions"]


async def test_normal_verify_and_reissue_associate_the_registered_name(
    app_client: httpx.AsyncClient, settings: Settings
) -> None:
    """验证常规校验与续签生成的签名头均正确绑定用户名。

    Args: app_client, settings。
    """
    received = await admin_headers(app_client)
    renewed = await app_client.get(reissue(received["x-auth-user-id"]))
    assert renewed.status_code == 200
    for issued in (received, renewed.headers):
        context = SignedContext(
            issued["x-auth-user-id"],
            issued["x-auth-role"],
            issued["x-auth-permissions"],
            int(issued["x-auth-exp"]),
        )
        assert issued["x-auth-username"] == "admin"
        key = settings.edge_signing_secret.get_secret_value()
        assert issued["x-auth-sig"] == sign_context(key, context)
        assert issued.get("x-auth-sig-v2") == sign_named_context(
            key, context, issued["x-auth-username"]
        )


async def test_the_new_expiry_is_pushed_forward(
    app_client: httpx.AsyncClient,
) -> None:
    """验证续签响应中的过期时间戳不早于原始时间戳且签名非空。

    Args: app_client。
    """
    first = await admin_headers(app_client)

    response = await app_client.get(reissue(first["x-auth-user-id"]))

    assert int(response.headers["x-auth-exp"]) >= int(first["x-auth-exp"])
    assert response.headers["x-auth-sig"] != ""


async def test_an_unknown_user_is_a_marked_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证续签不存在的用户时返回带标记头的 404 且不签发身份头。

    Args: app_client。
    """
    response = await app_client.get(reissue(str(uuid.uuid4())))

    assert response.status_code == 404
    assert response.headers.get("X-Auth-User-Lookup") == "miss"
    assert "x-auth-sig" not in response.headers


async def test_the_service_key_is_required(
    app_client: httpx.AsyncClient,
) -> None:
    """验证续签接口拒绝无效的服务级密钥。

    Args: app_client。
    """
    first = await admin_headers(app_client)

    response = await app_client.get(
        reissue(first["x-auth-user-id"]), headers={"X-Service-Key": "nope"}
    )

    assert response.status_code == 401
    assert "x-auth-sig" not in response.headers


async def test_a_deactivated_account_cannot_renew(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已停用账号无法通过内部端点续签身份头。

    Args: app_client。
    """
    token = await admin_token(app_client)
    auth = {"Authorization": f"Bearer {token}"}
    role_id = (
        await app_client.get(f"{API_PREFIX}/roles", headers=auth)
    ).json()["data"]["items"][0]["id"]
    created = await app_client.post(
        f"{API_PREFIX}/users",
        headers=auth,
        json={
            "username": "renew_probe",
            "email": "renew_probe@example.com",
            "password": "Probe123456",
            "role_id": role_id,
        },
    )
    user_id = created.json()["data"]["id"]
    await app_client.post(
        f"{API_PREFIX}/users/{user_id}:deactivate", headers=auth
    )

    response = await app_client.get(reissue(user_id))

    assert response.status_code == 401
    assert "x-auth-sig" not in response.headers
