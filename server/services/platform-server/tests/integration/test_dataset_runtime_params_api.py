"""验证台账采集运行参数的默认读取、覆盖写入、分组重置与权限校验。"""

from typing import Any

import httpx
import pytest
from conftest import SignHeaders

from platform_server.apps.dataset.catalog import DATASET_MANAGE, DATASET_VIEW
from platform_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

# 运行参数接口前缀
RUNTIME_PARAMS_URL = f"{API_PREFIX}/dataset-tables/runtime-params"
SECTION_URL = f"{RUNTIME_PARAMS_URL}/dataset"  # 台账参数分组接口地址
RESET_URL = f"{RUNTIME_PARAMS_URL}/dataset:reset"  # 台账参数重置接口地址
HTTP_OK = 200  # HTTP 成功状态码
HTTP_BAD_REQUEST = 400  # HTTP 参数错误状态码
HTTP_FORBIDDEN = 403  # HTTP 无权限状态码
RUNTIME_PARAM_UNKNOWN = 41020  # 未知运行参数分组错误码
SWITCH_KEY = "dataset_enabled"  # 采集总开关参数键
RETENTION_SWITCH_KEY = "dataset_retention_enabled"  # 数据清理开关参数键
EXPECTED_KEYS = {  # 台账分组应包含的参数键集合
    "dataset_enabled",
    "dataset_interval_s",
    "dataset_recompute_tail_buckets",
    "dataset_max_buckets_per_tick",
    "dataset_table_timeout_s",
    "dataset_retention_enabled",
    "dataset_retention_interval_s",
    "dataset_retention_max_rows_per_run",
    "dataset_retention_table_timeout_s",
}


def items_of(response: httpx.Response) -> dict[str, dict[str, Any]]:
    """把条目按键索引。

    Args: response。
    """
    body: dict[str, Any] = response.json()
    return {item["key"]: item for item in body["data"]}


async def test_the_group_lists_exactly_the_collector_knobs(
    app_client: httpx.AsyncClient,
) -> None:
    """验证台账分组接口返回全部且仅返回采集相关参数。Args: app_client。"""
    response = await app_client.get(RUNTIME_PARAMS_URL)

    assert response.status_code == HTTP_OK, response.text
    assert set(items_of(response)) == EXPECTED_KEYS


async def test_the_two_switches_are_dangerous_in_opposite_directions(
    app_client: httpx.AsyncClient,
) -> None:
    """验证采集开关与清理开关的危险方向相反。Args: app_client。"""
    response = await app_client.get(RUNTIME_PARAMS_URL)

    items = items_of(response)
    assert items[SWITCH_KEY]["danger"] == "off"
    assert items[RETENTION_SWITCH_KEY]["danger"] == "on"


async def test_the_retention_switch_ships_off_and_says_what_it_deletes(
    app_client: httpx.AsyncClient,
) -> None:
    """验证清理开关默认关闭并声明对应元数据。Args: app_client。"""
    response = await app_client.get(RUNTIME_PARAMS_URL)

    switch = items_of(response)[RETENTION_SWITCH_KEY]
    assert switch["kind"] == "switch"
    assert switch["value"] is False
    assert switch["default_value"] is False
    assert switch["env_name"] == "PLATFORM_DATASET_RETENTION_ENABLED"
    assert switch["write_code"] == DATASET_MANAGE


async def test_the_switch_says_which_direction_is_dangerous(
    app_client: httpx.AsyncClient,
) -> None:
    """验证采集开关声明关闭为危险方向及权限元数据。Args: app_client。"""
    response = await app_client.get(RUNTIME_PARAMS_URL)

    switch = items_of(response)[SWITCH_KEY]
    assert switch["kind"] == "switch"
    assert switch["danger"] == "off"
    assert switch["env_name"] == "PLATFORM_DATASET_ENABLED"
    assert switch["write_code"] == DATASET_MANAGE


async def test_turning_the_collector_on_sticks(
    app_client: httpx.AsyncClient,
) -> None:
    """验证开启采集开关后覆盖值持久生效且保留默认值。Args: app_client。"""
    written = await app_client.put(
        SECTION_URL, json={"values": {SWITCH_KEY: True}}
    )
    assert written.status_code == HTTP_OK, written.text

    reread = items_of(await app_client.get(RUNTIME_PARAMS_URL))[SWITCH_KEY]
    assert reread["value"] is True
    assert reread["is_overridden"] is True
    assert reread["default_value"] is False


async def test_resetting_the_group_puts_it_back_on_the_environment(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重置分组会将参数恢复为默认值。Args: app_client。"""
    await app_client.put(SECTION_URL, json={"values": {SWITCH_KEY: True}})

    reset = await app_client.post(RESET_URL)

    assert reset.status_code == HTTP_OK, reset.text
    switch = items_of(reset)[SWITCH_KEY]
    assert switch["is_overridden"] is False
    assert switch["value"] == switch["default_value"]


async def test_a_number_is_refused_where_a_switch_is_expected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证开关参数拒绝非法数值输入。Args: app_client。"""
    response = await app_client.put(
        SECTION_URL, json={"values": {SWITCH_KEY: 1}}
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == 40001


async def test_another_groups_name_is_not_reachable_from_here(
    app_client: httpx.AsyncClient,
) -> None:
    """验证台账参数入口拒绝修改其他分组的参数。Args: app_client。"""
    response = await app_client.put(
        f"{RUNTIME_PARAMS_URL}/dashboard",
        json={"values": {"publish_window_ms": 3000}},
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == RUNTIME_PARAM_UNKNOWN


async def test_reading_the_knobs_needs_the_view_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证读取台账运行参数需要查看权限。Args: app_client, sign。"""
    response = await app_client.get(
        RUNTIME_PARAMS_URL, headers=sign([DATASET_MANAGE])
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_view_code_alone_cannot_flip_the_switch(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅有查看权限无法修改运行参数。Args: app_client, sign。"""
    response = await app_client.put(
        SECTION_URL,
        json={"values": {SWITCH_KEY: True}},
        headers=sign([DATASET_VIEW]),
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_setting_runtime_parameter_keeps_verified_name_and_account_id(
    app_client: httpx.AsyncClient,
) -> None:
    """验证写入参数会记录操作者账号与姓名且提示不含星号。Args: app_client。"""
    actor = app_client.headers["X-Auth-User-Id"]
    written = await app_client.put(
        SECTION_URL, json={"values": {"dataset_interval_s": 65}}
    )
    assert written.status_code == HTTP_OK
    row = items_of(written)["dataset_interval_s"]
    assert (row["updated_by"], row["updated_by_name"]) == (actor, "测试员")
    loaded = items_of(await app_client.get(RUNTIME_PARAMS_URL))
    assert loaded["dataset_interval_s"]["updated_by_name"] == "测试员"
    assert loaded[SWITCH_KEY]["updated_by_name"] is None
    assert "**" not in loaded[SWITCH_KEY]["hint"]
    assert "**" not in loaded[RETENTION_SWITCH_KEY]["hint"]


async def test_older_signed_writer_leaves_name_empty(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺少 v2 签名的写入会将更新者姓名置空。Args: app_client。"""
    payload = {"values": {"dataset_interval_s": 65}}
    await app_client.put(SECTION_URL, json=payload)
    del app_client.headers["X-Auth-Sig-V2"]
    written = await app_client.put(
        SECTION_URL, json={"values": {"dataset_interval_s": 70}}
    )
    assert written.status_code == HTTP_OK
    row = items_of(written)["dataset_interval_s"]
    assert row["updated_by"] == app_client.headers["X-Auth-User-Id"]
    assert row["updated_by_name"] is None
