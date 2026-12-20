"""验证运行参数接口的默认读取、覆盖写入、恢复默认与整组重置契约。"""

from typing import Any

import httpx
import pytest

from platform_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

RUNTIME_PARAMS_URL = f"{API_PREFIX}/runtime-params"  # 运行参数接口地址。
DASHBOARD_SECTION_URL = f"{RUNTIME_PARAMS_URL}/dashboard"  # 大屏参数分组地址。
RESET_URL = f"{RUNTIME_PARAMS_URL}/dashboard:reset"  # 大屏参数重置地址。
HTTP_OK = 200  # 成功状态码。
HTTP_BAD_REQUEST = 400  # 请求无效状态码。
HTTP_VALUE_REJECTED = 400  # 参数值被拒绝状态码。
RUNTIME_PARAM_UNKNOWN = 41020  # 未知运行参数错误码。
WINDOW_KEY = "publish_window_ms"  # 发布窗口参数键名。
EXPECTED_KEYS = {  # 大屏分组预期参数键集合。
    "publish_window_ms",
    "publish_max_items",
    "publish_reconcile_interval_s",
}


def rows_of(response: httpx.Response) -> list[dict[str, Any]]:
    """取信封里的条目数组。

    Args: response。
    """
    body: dict[str, Any] = response.json()
    return list(body["data"])


def items_of(response: httpx.Response) -> dict[str, dict[str, Any]]:
    """把条目按键索引。

    Args: response。
    """
    return {item["key"]: item for item in rows_of(response)}


async def read_dashboard_section(
    client: httpx.AsyncClient,
) -> dict[str, dict[str, Any]]:
    """读 dashboard 分组此刻的全部条目。

    Args: client。
    """
    response = await client.get(
        RUNTIME_PARAMS_URL, params={"section": "dashboard"}
    )
    assert response.status_code == HTTP_OK
    return items_of(response)


async def test_the_dashboard_section_lists_exactly_the_registered_knobs(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏分组仅返回已登记参数。Args: app_client。"""
    items = await read_dashboard_section(app_client)
    assert set(items) == EXPECTED_KEYS


async def test_an_untouched_knob_reports_the_environment_default(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未覆盖参数报告环境变量默认值。Args: app_client。"""
    item = (await read_dashboard_section(app_client))[WINDOW_KEY]
    assert item["value"] == item["default_value"]
    assert item["is_overridden"] is False
    assert item["updated_at"] is None


async def test_every_knob_carries_the_environment_variable_name(
    app_client: httpx.AsyncClient,
) -> None:
    """验证运行参数条目携带对应环境变量名。Args: app_client。"""
    items = await read_dashboard_section(app_client)
    assert items[WINDOW_KEY]["env_name"] == "PLATFORM_PUBLISH_WINDOW_MS"


async def test_the_catalog_never_exposes_a_secret(
    app_client: httpx.AsyncClient,
) -> None:
    """验证运行参数目录不暴露密钥类配置。Args: app_client。"""
    items = await read_dashboard_section(app_client)
    assert "edge_signing_secret" not in items


async def test_a_written_value_becomes_the_effective_one(
    app_client: httpx.AsyncClient,
) -> None:
    """验证写入覆盖值后返回生效值并保留默认值。Args: app_client。"""
    before = (await read_dashboard_section(app_client))[WINDOW_KEY]
    wanted = int(before["default_value"]) + 100
    response = await app_client.put(
        DASHBOARD_SECTION_URL, json={"values": {WINDOW_KEY: wanted}}
    )
    assert response.status_code == HTTP_OK
    after = items_of(response)[WINDOW_KEY]
    assert after["value"] == wanted
    assert after["is_overridden"] is True
    assert after["default_value"] == before["default_value"]


async def test_a_written_value_is_still_there_on_the_next_read(
    app_client: httpx.AsyncClient,
) -> None:
    """验证写入的覆盖值在后续读取中持久可见并记录修改人。Args: app_client。"""
    before = (await read_dashboard_section(app_client))[WINDOW_KEY]
    wanted = int(before["default_value"]) + 100
    await app_client.put(
        DASHBOARD_SECTION_URL, json={"values": {WINDOW_KEY: wanted}}
    )
    after = (await read_dashboard_section(app_client))[WINDOW_KEY]
    assert after["value"] == wanted
    assert after["updated_by"]


async def test_writing_one_knob_leaves_its_neighbours_alone(
    app_client: httpx.AsyncClient,
) -> None:
    """验证修改单个参数不影响同组其他参数。Args: app_client。"""
    before = await read_dashboard_section(app_client)
    wanted = int(before[WINDOW_KEY]["default_value"]) + 100
    await app_client.put(
        DASHBOARD_SECTION_URL, json={"values": {WINDOW_KEY: wanted}}
    )
    after = await read_dashboard_section(app_client)
    untouched = [
        key
        for key in EXPECTED_KEYS - {WINDOW_KEY}
        if after[key]["is_overridden"]
    ]
    assert untouched == []


async def test_writing_the_default_back_stops_the_override(
    app_client: httpx.AsyncClient,
) -> None:
    """验证写回默认值会解除覆盖标记。Args: app_client。"""
    before = (await read_dashboard_section(app_client))[WINDOW_KEY]
    await app_client.put(
        DASHBOARD_SECTION_URL,
        json={"values": {WINDOW_KEY: int(before["default_value"]) + 100}},
    )
    await app_client.put(
        DASHBOARD_SECTION_URL,
        json={"values": {WINDOW_KEY: before["default_value"]}},
    )
    after = (await read_dashboard_section(app_client))[WINDOW_KEY]
    assert after["is_overridden"] is False


async def test_reset_puts_the_whole_group_back_on_the_environment(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重置接口将整组参数恢复为环境变量默认值。Args: app_client。"""
    before = (await read_dashboard_section(app_client))[WINDOW_KEY]
    await app_client.put(
        DASHBOARD_SECTION_URL,
        json={"values": {WINDOW_KEY: int(before["default_value"]) + 100}},
    )
    response = await app_client.post(RESET_URL)
    assert response.status_code == HTTP_OK
    overridden = [
        key for key, item in items_of(response).items() if item["is_overridden"]
    ]
    assert overridden == []


async def test_an_unregistered_key_is_turned_away(
    app_client: httpx.AsyncClient,
) -> None:
    """验证写入未登记参数键会被拒绝。Args: app_client。"""
    response = await app_client.put(
        DASHBOARD_SECTION_URL, json={"values": {"postgres_host": 1}}
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == RUNTIME_PARAM_UNKNOWN


async def test_an_unregistered_section_is_turned_away(
    app_client: httpx.AsyncClient,
) -> None:
    """验证写入未登记参数分组会被拒绝。Args: app_client。"""
    response = await app_client.put(
        f"{RUNTIME_PARAMS_URL}/opcua", json={"values": {WINDOW_KEY: 1000}}
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == RUNTIME_PARAM_UNKNOWN


async def test_reading_an_unregistered_section_is_turned_away(
    app_client: httpx.AsyncClient,
) -> None:
    """验证读取未登记参数分组会被拒绝。Args: app_client。"""
    response = await app_client.get(
        RUNTIME_PARAMS_URL, params={"section": "opcua"}
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_a_value_outside_the_declared_range_is_turned_away(
    app_client: httpx.AsyncClient,
) -> None:
    """验证超出声明取值范围的参数值会被拒绝。Args: app_client。"""
    items = await read_dashboard_section(app_client)
    beyond = int(items[WINDOW_KEY]["maximum"]) + 1
    response = await app_client.put(
        DASHBOARD_SECTION_URL, json={"values": {WINDOW_KEY: beyond}}
    )
    assert response.status_code == HTTP_VALUE_REJECTED


async def test_an_empty_write_is_turned_away(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空的运行参数写入请求会被拒绝。Args: app_client。"""
    response = await app_client.put(DASHBOARD_SECTION_URL, json={"values": {}})
    assert response.status_code == HTTP_VALUE_REJECTED


async def test_listing_without_a_filter_answers_every_section(
    app_client: httpx.AsyncClient,
) -> None:
    """验证不带分组筛选时返回所有运行参数分组。Args: app_client。"""
    response = await app_client.get(RUNTIME_PARAMS_URL)
    names = {row["section"] for row in rows_of(response)}
    assert names == {"dashboard"}


async def test_every_item_declares_the_code_needed_to_write_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证每个运行参数条目声明所需写权限码。Args: app_client。"""
    response = await app_client.get(RUNTIME_PARAMS_URL)
    codes = {row["write_code"] for row in rows_of(response)}
    assert codes == {"dashboard:edit"}


async def test_an_override_records_what_the_value_was_before(
    app_client: httpx.AsyncClient,
) -> None:
    """验证覆盖写入会记录修改前的值。Args: app_client。"""
    before = (await read_dashboard_section(app_client))[WINDOW_KEY]
    await app_client.put(
        DASHBOARD_SECTION_URL,
        json={"values": {WINDOW_KEY: int(before["default_value"]) + 100}},
    )
    after = (await read_dashboard_section(app_client))[WINDOW_KEY]
    assert after["previous_value"] == before["default_value"]


async def test_an_untouched_item_has_no_previous_value(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未覆盖参数没有前值记录。Args: app_client。"""
    item = (await read_dashboard_section(app_client))[WINDOW_KEY]
    assert item["previous_value"] is None


@pytest.mark.parametrize(
    ("path", "section", "key", "value"),
    [
        (
            "report-schedules/runtime-params",
            "report",
            "report_schedule_enabled",
            True,
        ),
        (
            "modeling-runtime-params",
            "modeling",
            "modeling_run_keep_per_pipeline",
            45,
        ),
        ("ac-runtime-params", "hvac", "acstartup_max_rows", 50000),
        (
            "collect-live-runtime-params",
            "live",
            "collect_live_max_points",
            1337,
        ),
    ],
)
async def test_module_settings_roundtrip(
    app_client: httpx.AsyncClient,
    path: str,
    section: str,
    key: str,
    value: bool | int,
) -> None:
    """验证各模块运行参数的读取、覆盖与重置往返一致。

    Args: app_client, path, section, key, value。
    """
    root = f"{API_PREFIX}/{path}"
    url = f"{root}/{section}"
    previous = items_of(await app_client.get(root))[key]["default_value"]
    result = await app_client.put(url, json={"values": {key: value}})
    assert result.status_code == HTTP_OK
    assert items_of(result)[key]["value"] == value
    assert items_of(await app_client.get(root))[key]["value"] == value
    restored = items_of(await app_client.post(url + ":reset"))[key]
    assert restored["value"] == previous
    assert not restored["is_overridden"]


async def test_invalid_budget_is_atomic(app_client: httpx.AsyncClient) -> None:
    """验证跨参数约束校验失败时整批写入保持原子回滚。Args: app_client。"""
    root = f"{API_PREFIX}/ac-runtime-params"
    result = await app_client.put(
        root + "/hvac",
        json={"values": {"acpublish_interval_s": 61, "acpublish_budget_s": 62}},
    )
    assert result.status_code == HTTP_BAD_REQUEST
    assert result.json()["details"]
    assert not any(
        row["is_overridden"] for row in rows_of(await app_client.get(root))
    )

    lease_exceeded = await app_client.put(
        root + "/hvac",
        json={"values": {"acpublish_interval_s": 180}},
    )
    assert lease_exceeded.status_code == HTTP_BAD_REQUEST
    assert (
        lease_exceeded.json()["details"][0]["field"]
        == "values.acpublish_interval_s"
    )
