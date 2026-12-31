"""验证采集与归档运行参数接口的分组隔离、覆盖校验与计划下发契约。"""

from typing import Any

import httpx
import pytest

from integration.collect_helpers import PLAN, payload
from lib.config import load_settings
from platform_server.settings import API_PREFIX, Settings

pytestmark = pytest.mark.requires_postgres

COLLECT_PARAMS_URL = f"{API_PREFIX}/collect-runtime-params"  # 采集参数接口
DASHBOARD_PARAMS_URL = f"{API_PREFIX}/runtime-params"  # 大屏运行参数接口
HTTP_OK = 200  # 成功状态码
HTTP_BAD_REQUEST = 400  # 参数错误状态码
RUNTIME_PARAM_UNKNOWN = 41020  # 未知运行参数分组错误码

ARCHIVE_SECTION_URL = f"{COLLECT_PARAMS_URL}/archive"  # 归档分组接口
COLLECT_SECTION_URL = f"{COLLECT_PARAMS_URL}/collect"  # 采集分组接口


def items_of(response: httpx.Response) -> dict[str, dict[str, Any]]:
    """把条目按 `(分组, 键)` 索引。

    Args: response。
    """
    body: dict[str, Any] = response.json()
    return {(item["section"], item["key"]): item for item in list(body["data"])}


def service_headers() -> dict[str, str]:
    """内部计划端点要的服务级密钥头。"""
    settings = load_settings(Settings)
    return {"X-Service-Key": settings.edge_service_key.get_secret_value()}


async def test_the_collect_face_lists_both_sections(
    app_client: httpx.AsyncClient,
) -> None:
    """验证采集参数接口返回采集与归档分组且不含大屏分组。Args: app_client。"""
    response = await app_client.get(COLLECT_PARAMS_URL)
    assert response.status_code == HTTP_OK
    keys = set(items_of(response))
    assert ("collect", "snapshot_flush_interval_ms") in keys
    assert ("archive", "enabled") in keys
    assert all(section != "dashboard" for section, _ in keys)


async def test_the_dashboard_face_never_leaks_collect_sections(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏参数接口仅返回大屏分组参数。Args: app_client。"""
    response = await app_client.get(DASHBOARD_PARAMS_URL)
    assert response.status_code == HTTP_OK
    assert all(
        item["section"] == "dashboard" for item in list(response.json()["data"])
    )


async def test_a_collect_section_is_unknown_to_the_dashboard_face(
    app_client: httpx.AsyncClient,
) -> None:
    """验证通过大屏接口修改归档分组被判为未知分组。Args: app_client。"""
    response = await app_client.put(
        f"{DASHBOARD_PARAMS_URL}/archive", json={"values": {"enabled": False}}
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == RUNTIME_PARAM_UNKNOWN


async def test_a_dashboard_section_is_unknown_to_the_collect_face(
    app_client: httpx.AsyncClient,
) -> None:
    """验证通过采集接口修改大屏分组被判为未知分组。Args: app_client。"""
    response = await app_client.put(
        f"{COLLECT_PARAMS_URL}/dashboard",
        json={"values": {"publish_window_ms": 500}},
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == RUNTIME_PARAM_UNKNOWN


async def test_an_override_travels_with_the_plan(
    app_client: httpx.AsyncClient,
) -> None:
    """验证参数覆盖写入后随计划下发并推进计划版本。Args: app_client。"""
    before = payload(await app_client.get(PLAN, headers=service_headers()))
    written = await app_client.put(
        ARCHIVE_SECTION_URL, json={"values": {"enabled": False}}
    )
    assert written.status_code == HTTP_OK
    after = payload(await app_client.get(PLAN, headers=service_headers()))
    assert after["params"]["archive"]["enabled"] is False
    assert after["version"] != before["version"]


async def test_reset_takes_the_override_out_of_the_plan(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重置参数分组后从下发计划中移除覆盖项。Args: app_client。"""
    await app_client.put(
        ARCHIVE_SECTION_URL, json={"values": {"enabled": False}}
    )
    reset = await app_client.post(f"{ARCHIVE_SECTION_URL}:reset")
    assert reset.status_code == HTTP_OK
    plan = payload(await app_client.get(PLAN, headers=service_headers()))
    assert "archive" not in plan["params"]


async def test_a_number_is_refused_where_a_switch_is_expected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证布尔开关参数拒绝整数输入并返回 400。Args: app_client。"""
    response = await app_client.put(
        ARCHIVE_SECTION_URL, json={"values": {"enabled": 1}}
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_an_out_of_range_value_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证超出允许范围的参数值返回 400。Args: app_client。"""
    response = await app_client.put(
        COLLECT_SECTION_URL,
        json={"values": {"snapshot_flush_interval_ms": 1}},
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_every_item_carries_tier_and_danger(
    app_client: httpx.AsyncClient,
) -> None:
    """验证运行参数列表包含生效档位、危险方向与环境变量名。Args: app_client。"""
    response = await app_client.get(COLLECT_PARAMS_URL)
    items = items_of(response)
    assert items[("collect", "heartbeat_interval_s")]["tier"] == "reconnect"
    assert items[("archive", "enabled")]["danger"] == "off"
    assert items[("archive", "enabled")]["env_name"] == (
        "COLLECT_ARCHIVE_ENABLED"
    )
