"""验证大屏复制、导出与导入的可移植性、校验及未解析绑定上报契约。"""

import uuid
from typing import Any

import httpx
import pytest
from conftest import SEEDED_SOURCE_ID, SignHeaders

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    HTTP_BAD_REQUEST,
    HTTP_CONFLICT,
    HTTP_CREATED,
    HTTP_NOT_FOUND,
    data_of,
    make_dashboard,
    make_project,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)

pytestmark = pytest.mark.requires_postgres

HTTP_OK = 200  # 请求成功状态码
HTTP_FORBIDDEN = 403  # 权限不足状态码
KNOWN_KEY = f"{SEEDED_SOURCE_ID}:outlet_temp"  # 已存在的测试点位键
MISSING_KEY = f"{SEEDED_SOURCE_ID}:nowhere"  # 不存在的测试点位键
MISSING_ID = "00000000-0000-7000-8000-000000000000"  # 不存在的测试标识
IMPORT_URL = f"{DASHBOARDS_URL}:import"  # 大屏导入动作路由


def id_keys(payload: object, prefix: str = "") -> list[str]:
    """递归收集载荷中所有以标识命名的键路径。

    Args: payload, prefix。
    """
    found: list[str] = []
    if isinstance(payload, dict):
        for key, value in payload.items():
            path = f"{prefix}{key}"
            if key == "id" or str(key).endswith("_id"):
                found.append(path)
            found.extend(id_keys(value, f"{path}."))
    elif isinstance(payload, list):
        for index, item in enumerate(payload):
            found.extend(id_keys(item, f"{prefix}[{index}]."))
    return found


async def make_screen(client: httpx.AsyncClient) -> dict[str, Any]:
    """创建一个测试项目及其空大屏。

    Args: client。
    """
    project_id = await make_project(client)
    return await make_dashboard(client, project_id=project_id)


async def fill_screen(client: httpx.AsyncClient, dashboard_id: str) -> None:
    """向大屏写入包含页头与绑定节点的示例节点树。

    Args: client, dashboard_id。
    """
    parent_id = str(uuid.uuid4())
    await client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}:replace-layout",
        json={
            "expected_version": 1,
            "nodes": [
                {
                    "id": parent_id,
                    "module_type": "header",
                    "client_key": "top",
                    "x": 0,
                    "y": 0,
                    "w": 1920,
                    "h": 96,
                    "bindings": [],
                },
                {
                    "module_type": "twin-view",
                    "parent_id": parent_id,
                    "x": 10,
                    "y": 20,
                    "w": 400,
                    "h": 300,
                    "bindings": [
                        {
                            "field_key": "anchorValues[0].value",
                            "source_kind": "opcua",
                            "node_key": KNOWN_KEY,
                        }
                    ],
                },
            ],
        },
    )


async def export_of(
    client: httpx.AsyncClient, dashboard_id: str
) -> dict[str, Any]:
    """导出指定大屏并返回导出载荷。

    Args: client, dashboard_id。
    """
    response = await client.post(f"{DASHBOARDS_URL}/{dashboard_id}:export")
    assert response.status_code == HTTP_OK
    return data_of(response)


async def filled_screen(client: httpx.AsyncClient) -> dict[str, Any]:
    """创建并填充示例节点树的大屏。

    Args: client。
    """
    dashboard = await make_screen(client)
    await fill_screen(client, str(dashboard["id"]))
    return dashboard


async def import_package(
    client: httpx.AsyncClient, body: dict[str, Any]
) -> httpx.Response:
    """发送一次大屏导入请求。

    Args: client, body。
    """
    return await client.post(IMPORT_URL, json=body)


async def test_an_exported_package_carries_no_identifiers(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导出载荷不包含任何内部标识字段。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    assert id_keys(package) == []


async def test_a_node_without_a_client_key_gets_one_in_the_package(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺少客户端键的节点在导出载荷中获得补全键。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    assert all(node["client_key"] for node in package["nodes"])


async def test_exporting_the_same_screen_twice_gives_the_same_package(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复导出同一大屏得到一致载荷。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    first = await export_of(app_client, str(dashboard["id"]))
    assert first == await export_of(app_client, str(dashboard["id"]))


async def test_the_package_expresses_the_tree_with_parent_keys(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导出载荷通过父节点键表达节点层级关系。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    keys = {node["client_key"] for node in package["nodes"]}
    parents = {node["parent_key"] for node in package["nodes"]} - {None}
    assert len(parents) == 1
    assert parents <= keys


async def test_the_package_carries_the_geometry_under_the_short_names(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导出载荷使用约定的短字段名保留节点几何属性。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    child = next(
        node for node in package["nodes"] if node["module_type"] == "twin-view"
    )
    assert (child["x"], child["y"], child["w"], child["h"]) == (
        10,
        20,
        400,
        300,
    )


async def test_exporting_a_dashboard_that_is_not_there_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导出不存在的大屏返回未找到及业务错误码。

    Args: app_client。
    """
    response = await app_client.post(f"{DASHBOARDS_URL}/{MISSING_ID}:export")
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == 41002


async def test_a_viewer_may_export_because_nothing_changes(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具查看权限的调用方可以导出大屏。

    Args: app_client, sign。
    """
    dashboard = await make_screen(app_client)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:export",
        headers=sign([DASHBOARD_VIEW]),
    )
    assert response.status_code == HTTP_OK


async def test_a_copy_lands_in_the_source_project_with_a_suffixed_name(
    app_client: httpx.AsyncClient,
) -> None:
    """验证复制默认落入源项目并附加副本名称后缀。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:duplicate", json={}
    )
    assert response.status_code == HTTP_CREATED
    copied = data_of(response)
    assert copied["project_id"] == dashboard["project_id"]
    assert copied["name"] == f"{dashboard['name']} 副本"


async def test_a_copy_gets_its_own_identifiers(
    app_client: httpx.AsyncClient,
) -> None:
    """验证复制大屏及其节点均获得全新独立标识。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    source = await app_client.get(f"{DASHBOARDS_URL}/{dashboard['id']}")
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:duplicate", json={}
    )
    copied = data_of(response)
    original = {node["id"] for node in data_of(source)["nodes"]}
    assert copied["id"] != dashboard["id"]
    assert {node["id"] for node in copied["nodes"]}.isdisjoint(original)


async def test_a_copy_carries_the_whole_tree_and_its_bindings(
    app_client: httpx.AsyncClient,
) -> None:
    """验证复制大屏完整保留节点树与绑定配置。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:duplicate", json={}
    )
    copied = data_of(response)
    slots = [
        binding["field_key"]
        for node in copied["nodes"]
        for binding in node["bindings"]
    ]
    assert len(copied["nodes"]) == 2
    assert slots == ["anchorValues[0].value"]


async def test_copying_leaves_the_source_screen_untouched(
    app_client: httpx.AsyncClient,
) -> None:
    """验证复制操作不会修改源大屏内容。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    before = await export_of(app_client, str(dashboard["id"]))
    await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:duplicate", json={}
    )
    assert await export_of(app_client, str(dashboard["id"])) == before


async def test_a_copy_can_be_renamed_and_sent_to_another_project(
    app_client: httpx.AsyncClient,
) -> None:
    """验证复制时支持重命名并写入目标项目。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    elsewhere = await make_project(app_client, name="储能")
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:duplicate",
        json={"new_name": "备份屏", "target_project_id": elsewhere},
    )
    copied = data_of(response)
    assert (copied["name"], copied["project_id"]) == ("备份屏", elsewhere)


async def test_copying_a_dashboard_that_is_not_there_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证复制不存在的大屏返回未找到状态码。

    Args: app_client。
    """
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{MISSING_ID}:duplicate", json={}
    )
    assert response.status_code == HTTP_NOT_FOUND


async def test_an_editor_cannot_copy_a_dashboard(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的调用方无法复制大屏。

    Args: app_client, sign。
    """
    dashboard = await make_screen(app_client)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:duplicate",
        json={},
        headers=sign([DASHBOARD_VIEW, DASHBOARD_EDIT]),
    )
    assert response.status_code == HTTP_FORBIDDEN


async def test_replaying_one_idempotency_key_makes_a_single_copy(
    app_client: httpx.AsyncClient,
) -> None:
    """验证相同幂等键重复复制仅生成一张副本。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    headers = {"Idempotency-Key": "copy-once"}
    first = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:duplicate",
        json={},
        headers=headers,
    )
    second = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:duplicate",
        json={},
        headers=headers,
    )
    assert data_of(second)["id"] == data_of(first)["id"]


async def test_importing_creates_a_dashboard_in_the_named_project(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导入可在指定目标项目中新建大屏。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    elsewhere = await make_project(app_client, name="储能")
    response = await import_package(
        app_client, {"project_id": elsewhere, "payload": package}
    )
    imported = data_of(response)
    assert response.status_code == HTTP_OK
    assert imported["project_id"] == elsewhere
    assert len(imported["nodes"]) == 2


async def test_an_imported_dashboard_can_be_named_on_the_way_in(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导入新建大屏时支持自定义名称。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    response = await import_package(
        app_client,
        {
            "project_id": dashboard["project_id"],
            "payload": package,
            "new_name": "导入屏",
        },
    )
    assert data_of(response)["name"] == "导入屏"


async def test_importing_over_a_target_keeps_its_identity_and_name(
    app_client: httpx.AsyncClient,
) -> None:
    """验证覆盖导入保留目标大屏标识与名称。

    Args: app_client。
    """
    source = await filled_screen(app_client)
    package = await export_of(app_client, str(source["id"]))
    target = await make_dashboard(
        app_client, project_id=str(source["project_id"]), name="旧屏"
    )
    response = await import_package(
        app_client,
        {
            "project_id": source["project_id"],
            "payload": package,
            "target_dashboard_id": target["id"],
        },
    )
    overwritten = data_of(response)
    assert (overwritten["id"], overwritten["name"]) == (target["id"], "旧屏")
    assert len(overwritten["nodes"]) == 2


async def test_overwriting_advances_the_row_version(
    app_client: httpx.AsyncClient,
) -> None:
    """验证覆盖导入推进目标大屏的行版本号。

    Args: app_client。
    """
    source = await filled_screen(app_client)
    package = await export_of(app_client, str(source["id"]))
    target = await make_dashboard(
        app_client, project_id=str(source["project_id"]), name="旧屏"
    )
    response = await import_package(
        app_client,
        {
            "project_id": source["project_id"],
            "payload": package,
            "target_dashboard_id": target["id"],
        },
    )
    assert data_of(response)["row_version"] > target["row_version"]


async def test_overwriting_drops_the_nodes_the_target_used_to_have(
    app_client: httpx.AsyncClient,
) -> None:
    """验证覆盖导入会替换目标大屏原有节点树。

    Args: app_client。
    """
    source = await filled_screen(app_client)
    package = await export_of(app_client, str(source["id"]))
    target = await filled_screen(app_client)
    await import_package(
        app_client,
        {
            "project_id": target["project_id"],
            "payload": package,
            "target_dashboard_id": target["id"],
        },
    )
    after = await app_client.get(f"{DASHBOARDS_URL}/{target['id']}")
    assert len(data_of(after)["nodes"]) == 2


async def test_overwriting_a_target_in_another_project_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证跨项目覆盖导入被拒绝并返回冲突错误。

    Args: app_client。
    """
    source = await filled_screen(app_client)
    package = await export_of(app_client, str(source["id"]))
    elsewhere = await make_project(app_client, name="储能")
    response = await import_package(
        app_client,
        {
            "project_id": elsewhere,
            "payload": package,
            "target_dashboard_id": source["id"],
        },
    )
    assert response.status_code == HTTP_CONFLICT
    assert response.json()["code"] == 41014


async def test_importing_into_a_project_that_is_not_there_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导入到不存在的项目返回未找到错误。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    response = await import_package(
        app_client, {"project_id": MISSING_ID, "payload": package}
    )
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == 41001


async def test_a_parent_key_that_is_not_in_the_package_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导入载荷包含悬空父节点键时被拒绝。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    package["nodes"][0]["parent_key"] = "nowhere"
    response = await import_package(
        app_client, {"project_id": dashboard["project_id"], "payload": package}
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == 41013


async def test_two_nodes_claiming_one_client_key_are_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导入载荷包含重复客户端键时被拒绝。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    package["nodes"][1]["client_key"] = package["nodes"][0]["client_key"]
    response = await import_package(
        app_client, {"project_id": dashboard["project_id"], "payload": package}
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == 41013


async def test_an_unregistered_module_type_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导入载荷包含未注册模块类型时被拒绝。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    package["nodes"][0]["module_type"] = "gauge-chart"
    response = await import_package(
        app_client, {"project_id": dashboard["project_id"], "payload": package}
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert response.json()["code"] == 41010


async def test_a_refused_import_leaves_no_dashboard_behind(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导入被拒绝后不会残留新建大屏。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    package["nodes"][0]["module_type"] = "gauge-chart"
    await import_package(
        app_client, {"project_id": dashboard["project_id"], "payload": package}
    )
    listed = await app_client.get(
        DASHBOARDS_URL, params={"project_id": dashboard["project_id"]}
    )
    assert listed.json()["data"]["total"] == 1


async def test_a_binding_to_a_missing_point_is_reported_not_dropped(
    app_client: httpx.AsyncClient,
) -> None:
    """验证导入时缺失点位绑定在未解析列表中逐条上报。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    package["nodes"][1]["bindings"][0]["node_key"] = MISSING_KEY
    response = await import_package(
        app_client, {"project_id": dashboard["project_id"], "payload": package}
    )
    assert response.status_code == HTTP_OK
    assert data_of(response)["unresolved_bindings"] == [
        {
            "node_key": MISSING_KEY,
            "field_key": "anchorValues[0].value",
            "source_kind": "opcua",
            "reason": "point_not_found",
        }
    ]


async def test_a_reported_binding_is_still_written_to_the_dashboard(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已上报的缺失点位绑定仍写入导入后的大屏。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    package["nodes"][1]["bindings"][0]["node_key"] = MISSING_KEY
    response = await import_package(
        app_client, {"project_id": dashboard["project_id"], "payload": package}
    )
    stored = [
        binding["node_key"]
        for node in data_of(response)["nodes"]
        for binding in node["bindings"]
    ]
    assert stored == [MISSING_KEY]


async def test_a_resolvable_package_reports_nothing_unresolved(
    app_client: httpx.AsyncClient,
) -> None:
    """验证所有绑定均有效时未解析列表为空。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    response = await import_package(
        app_client, {"project_id": dashboard["project_id"], "payload": package}
    )
    assert data_of(response)["unresolved_bindings"] == []


async def test_an_editor_cannot_import(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的调用方无法执行导入。

    Args: app_client, sign。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    response = await app_client.post(
        IMPORT_URL,
        json={"project_id": dashboard["project_id"], "payload": package},
        headers=sign([DASHBOARD_VIEW, DASHBOARD_EDIT]),
    )
    assert response.status_code == HTTP_FORBIDDEN


async def test_replaying_one_import_key_makes_a_single_dashboard(
    app_client: httpx.AsyncClient,
) -> None:
    """验证相同幂等键重复导入仅创建一张大屏。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    body = {"project_id": dashboard["project_id"], "payload": package}
    headers = {"Idempotency-Key": "import-once"}
    first = await app_client.post(IMPORT_URL, json=body, headers=headers)
    second = await app_client.post(IMPORT_URL, json=body, headers=headers)
    assert data_of(second)["id"] == data_of(first)["id"]


async def test_a_package_survives_export_import_export(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏经导出再导入后重新导出内容保持一致。

    Args: app_client。
    """
    dashboard = await filled_screen(app_client)
    package = await export_of(app_client, str(dashboard["id"]))
    response = await import_package(
        app_client, {"project_id": dashboard["project_id"], "payload": package}
    )
    again = await export_of(app_client, str(data_of(response)["id"]))
    assert again == package
