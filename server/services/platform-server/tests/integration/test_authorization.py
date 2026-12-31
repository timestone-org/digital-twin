"""验证直连平台服务时的身份认证与读写权限拦截契约。"""

from collections.abc import Callable

import httpx

from platform_server.apps.hvac.catalog import AC_VIEW

PREFIX = "/api/v1/platform"  # 平台接口前缀

SignHeaders = Callable[..., dict[str, str]]


async def test_a_request_without_identity_headers_is_401(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺少身份请求头时返回 401。

    Args: app_client。
    """
    response = await app_client.get(
        f"{PREFIX}/workshops", headers={"X-Auth-Sig": ""}
    )
    assert response.status_code == 401
    assert response.json()["code"] == 40100


async def test_forged_identity_headers_are_401(
    app_client: httpx.AsyncClient,
) -> None:
    """验证伪造签名的身份请求头被拒绝并返回 401。

    Args: app_client。
    """
    forged = {
        "X-Auth-User-Id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
        "X-Auth-Role": "admin",
        "X-Auth-Permissions": "W10",
        "X-Auth-Exp": "99999999999",
        "X-Auth-Sig": "0" * 64,
    }
    response = await app_client.post(
        f"{PREFIX}/workshops", json={"name": "伪造车间"}, headers=forged
    )
    assert response.status_code == 401
    assert response.json()["code"] == 40100


async def test_a_read_only_caller_can_list_but_not_write(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具读取权限的调用方可以查询但禁止写入。

    Args: app_client, sign。
    """
    viewer = sign([AC_VIEW])
    listing = await app_client.get(f"{PREFIX}/workshops", headers=viewer)
    assert listing.status_code == 200
    blocked = await app_client.post(
        f"{PREFIX}/workshops", json={"name": "只读也想建"}, headers=viewer
    )
    assert blocked.status_code == 403
    assert blocked.json()["code"] == 40106


async def test_a_caller_without_any_code_cannot_even_read(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证无任何权限码的调用方被拒绝读取受管接口。

    Args: app_client, sign。
    """
    response = await app_client.get(f"{PREFIX}/workshops", headers=sign([]))
    assert response.status_code == 403
    assert response.json()["code"] == 40106


async def test_expired_identity_headers_are_401(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证过期的身份请求头返回 401。

    Args: app_client, sign。
    """
    response = await app_client.get(
        f"{PREFIX}/workshops", headers=sign(lifetime_s=-1)
    )
    assert response.status_code == 401


async def test_liveness_needs_no_identity(
    app_client: httpx.AsyncClient,
) -> None:
    """验证存活探针接口无需身份认证即可访问。

    Args: app_client。
    """
    response = await app_client.get(
        f"{PREFIX}/health", headers={"X-Auth-Sig": ""}
    )
    assert response.status_code == 200
    assert response.json()["status"] == "alive"
