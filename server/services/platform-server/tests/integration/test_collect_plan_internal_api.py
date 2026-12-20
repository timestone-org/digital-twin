"""验证内部采集计划接口的服务级鉴权、凭据保护与版本号变更契约。"""

import httpx
import pytest

from integration.collect_helpers import (
    PLAN,
    POINTS,
    create_points,
    create_source,
    payload,
    point_item,
)
from lib.config import load_settings
from platform_server.settings import Settings

pytestmark = pytest.mark.requires_postgres


def service_headers() -> dict[str, str]:
    """构造携带有效服务级密钥的请求头。"""
    settings = load_settings(Settings)
    return {"X-Service-Key": settings.edge_service_key.get_secret_value()}


async def test_a_missing_service_key_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺少服务级密钥的请求被拒绝。

    Args: app_client。
    """
    response = await app_client.get(PLAN)
    assert response.status_code == 401


async def test_an_empty_service_key_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空服务级密钥请求被拒绝。

    Args: app_client。
    """
    response = await app_client.get(PLAN, headers={"X-Service-Key": ""})
    assert response.status_code == 401


async def test_a_wrong_service_key_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证错误的服务级密钥请求被拒绝。

    Args: app_client。
    """
    response = await app_client.get(PLAN, headers={"X-Service-Key": "nope"})
    assert response.status_code == 401


async def test_a_user_identity_alone_does_not_open_the_internal_face(
    app_client: httpx.AsyncClient,
) -> None:
    """验证仅携带用户身份不能访问内部采集计划接口。

    Args: app_client。
    """
    response = await app_client.get(PLAN)
    assert response.status_code == 401


async def test_the_plan_carries_the_source_and_its_points(
    app_client: httpx.AsyncClient,
) -> None:
    """验证采集计划完整携带数据源信息及其有序点位列表。

    Args: app_client。
    """
    source = await create_source(app_client)
    await create_points(
        app_client,
        source["id"],
        point_item("outlet_temp"),
        point_item("inlet_temp"),
    )
    response = await app_client.get(PLAN, headers=service_headers())
    assert response.status_code == 200
    plan = payload(response)
    found = [
        item for item in plan["sources"] if item["source_id"] == source["id"]
    ]
    assert len(found) == 1
    assert found[0]["protocol"] == "opcua"
    assert found[0]["endpoint"] == source["endpoint"]
    assert found[0]["read_mode"] == "subscribe"
    codes = [point["point_code"] for point in found[0]["points"]]
    assert codes == ["inlet_temp", "outlet_temp"]


async def test_the_plan_carries_the_decrypted_credential(
    app_client: httpx.AsyncClient,
) -> None:
    """验证内部计划返回解密后的口令且不暴露密文字段名。

    Args: app_client。
    """
    source = await create_source(app_client, credential="s3cr3t-p@ss")
    response = await app_client.get(PLAN, headers=service_headers())
    found = [
        item
        for item in payload(response)["sources"]
        if item["source_id"] == source["id"]
    ]
    assert found[0]["password"] == "s3cr3t-p@ss"
    assert "credential" not in response.text


async def test_a_source_without_a_credential_plans_anonymous(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未配置凭据的数据源在计划中呈现匿名认证信息。

    Args: app_client。
    """
    source = await create_source(app_client)
    response = await app_client.get(PLAN, headers=service_headers())
    found = [
        item
        for item in payload(response)["sources"]
        if item["source_id"] == source["id"]
    ]
    assert found[0]["password"] is None
    assert found[0]["username"] is None


async def test_a_disabled_source_is_left_out_of_the_plan(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已停用的数据源不包含在采集计划内。

    Args: app_client。
    """
    source = await create_source(app_client, is_enabled=False)
    response = await app_client.get(PLAN, headers=service_headers())
    ids = [item["source_id"] for item in payload(response)["sources"]]
    assert source["id"] not in ids


async def test_the_version_changes_when_a_point_is_added(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新增点位后采集计划版本号发生变化。

    Args: app_client。
    """
    source = await create_source(app_client)
    before = payload(await app_client.get(PLAN, headers=service_headers()))
    await create_points(app_client, source["id"])
    after = payload(await app_client.get(PLAN, headers=service_headers()))
    assert before["version"] != after["version"]


async def test_the_version_changes_when_a_point_is_removed(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除点位后采集计划版本号发生变化。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    before = payload(await app_client.get(PLAN, headers=service_headers()))
    await app_client.delete(f"{POINTS}/{batch['items'][0]['id']}")
    after = payload(await app_client.get(PLAN, headers=service_headers()))
    assert before["version"] != after["version"]


async def test_an_unchanged_plan_keeps_its_version(
    app_client: httpx.AsyncClient,
) -> None:
    """验证配置未变化时多次读取的采集计划版本号保持不变。

    Args: app_client。
    """
    await create_source(app_client)
    first = payload(await app_client.get(PLAN, headers=service_headers()))
    second = payload(await app_client.get(PLAN, headers=service_headers()))
    assert first["version"] == second["version"]


async def test_the_internal_face_stays_out_of_the_public_schema(
    app_client: httpx.AsyncClient,
) -> None:
    """验证内部采集计划路径不会出现在公开 OpenAPI 文档中。

    Args: app_client。
    """
    response = await app_client.get("/api/v1/platform/openapi.json")
    assert PLAN not in response.json()["paths"]
