"""验证大屏节点增删改查、键冲突及父子关系与模块类型校验契约。"""

import uuid

import httpx
import pytest

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    HTTP_BAD_REQUEST,
    HTTP_CONFLICT,
    HTTP_CREATED,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    NODES_URL,
    data_of,
    issue_fields,
    make_dashboard,
    make_node,
    make_project,
    node_body,
)
from platform_server.apps.dashboard.services import node_service

pytestmark = pytest.mark.requires_postgres


async def make_screen(client: httpx.AsyncClient) -> str:
    """创建测试项目与大屏并返回大屏标识。

    Args: client。
    """
    project_id = await make_project(client)
    dashboard = await make_dashboard(client, project_id=project_id)
    return str(dashboard["id"])


async def test_a_created_node_keeps_the_geometry_it_was_given(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建节点保留传入的位置与尺寸。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    node = await make_node(app_client, dashboard_id=dashboard_id)
    assert (node["x"], node["y"], node["w"], node["h"]) == (0, 0, 1920, 96)


async def test_a_created_node_answers_with_a_location_header(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建节点响应携带资源位置响应头。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes", json=node_body()
    )
    node_id = data_of(response)["id"]
    assert response.headers["Location"] == f"{NODES_URL}/{node_id}"


async def test_a_node_beyond_the_dashboard_cap_is_refused(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证超过单屏节点上限时拒绝继续创建节点。

    Args: app_client, monkeypatch。
    """
    monkeypatch.setattr(node_service, "MAX_NODES_PER_DASHBOARD", 2)
    dashboard_id = await make_screen(app_client)
    await make_node(app_client, dashboard_id=dashboard_id)
    await make_node(app_client, dashboard_id=dashboard_id)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes", json=node_body()
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert issue_fields(response) == [("nodes", "node_limit_reached")]


async def test_an_unregistered_module_type_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建未知模块类型的节点被拒绝并指出字段。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes",
        json=node_body(module_type="gauge-chart"),
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert issue_fields(response) == [("module_type", "module_type_unknown")]


async def test_the_unknown_module_error_carries_the_domain_code(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未知模块类型错误返回约定的业务错误码。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes",
        json=node_body(module_type="gauge-chart"),
    )
    assert response.json()["code"] == 41010


async def test_a_parent_that_does_not_exist_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证指定不存在的父节点时拒绝创建。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes",
        json=node_body(parent_id=str(uuid.uuid4())),
    )
    assert issue_fields(response) == [("parent_id", "parent_not_found")]


async def test_a_parent_on_another_dashboard_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证引用其他大屏上的父节点时拒绝创建。

    Args: app_client。
    """
    first = await make_screen(app_client)
    second = await make_screen(app_client)
    stranger = await make_node(app_client, dashboard_id=first)
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{second}/nodes",
        json=node_body(parent_id=stranger["id"]),
    )
    assert issue_fields(response) == [("parent_id", "parent_not_found")]


async def test_two_nodes_claiming_one_client_key_conflict(
    app_client: httpx.AsyncClient,
) -> None:
    """验证同一大屏内重复客户端键返回冲突错误。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    await make_node(
        app_client, dashboard_id=dashboard_id, body=node_body(client_key="a")
    )
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes",
        json=node_body(client_key="a"),
    )
    assert response.status_code == HTTP_CONFLICT
    assert response.json()["code"] == 41005
    assert issue_fields(response) == [("client_key", "client_key_taken")]


async def test_the_same_client_key_on_two_dashboards_is_fine(
    app_client: httpx.AsyncClient,
) -> None:
    """验证不同大屏允许使用相同的客户端键。

    Args: app_client。
    """
    first = await make_screen(app_client)
    second = await make_screen(app_client)
    await make_node(
        app_client, dashboard_id=first, body=node_body(client_key="a")
    )
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{second}/nodes", json=node_body(client_key="a")
    )
    assert response.status_code == HTTP_CREATED


async def test_an_update_keeps_the_node_id(
    app_client: httpx.AsyncClient,
) -> None:
    """验证局部更新节点后保留原标识并应用修改。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    node = await make_node(app_client, dashboard_id=dashboard_id)
    response = await app_client.patch(
        f"{NODES_URL}/{node['id']}", json={"x": 100, "z_index": 3}
    )
    assert data_of(response)["id"] == node["id"]
    assert (data_of(response)["x"], data_of(response)["z_index"]) == (100, 3)


async def test_reparenting_a_node_onto_itself_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证将节点父级设为自身时被拒绝。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    node = await make_node(app_client, dashboard_id=dashboard_id)
    response = await app_client.patch(
        f"{NODES_URL}/{node['id']}", json={"parent_id": node["id"]}
    )
    assert issue_fields(response) == [("parent_id", "parent_is_self")]


async def test_a_two_node_cycle_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证形成两节点父子环路的更新被拒绝。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    root = await make_node(
        app_client, dashboard_id=dashboard_id, body=node_body(client_key="r")
    )
    child = await make_node(
        app_client,
        dashboard_id=dashboard_id,
        body=node_body(client_key="c", parent_id=root["id"]),
    )
    response = await app_client.patch(
        f"{NODES_URL}/{root['id']}", json={"parent_id": child["id"]}
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert ("parent_id", "parent_cycle") in issue_fields(response)


async def test_clearing_the_parent_lifts_a_node_to_the_top(
    app_client: httpx.AsyncClient,
) -> None:
    """验证清空父节点标识可将节点提升为顶层节点。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    root = await make_node(
        app_client, dashboard_id=dashboard_id, body=node_body(client_key="r")
    )
    child = await make_node(
        app_client,
        dashboard_id=dashboard_id,
        body=node_body(client_key="c", parent_id=root["id"]),
    )
    response = await app_client.patch(
        f"{NODES_URL}/{child['id']}", json={"parent_id": None}
    )
    assert data_of(response)["parent_id"] is None


async def test_deleting_a_node_takes_its_subtree(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除父节点会一并移除其子节点。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    root = await make_node(
        app_client, dashboard_id=dashboard_id, body=node_body(client_key="r")
    )
    child = await make_node(
        app_client,
        dashboard_id=dashboard_id,
        body=node_body(client_key="c", parent_id=root["id"]),
    )
    deleted = await app_client.delete(f"{NODES_URL}/{root['id']}")
    assert deleted.status_code == HTTP_NO_CONTENT
    response = await app_client.get(f"{NODES_URL}/{child['id']}")
    assert response.status_code == HTTP_NOT_FOUND


async def test_the_node_listing_is_ordered_by_parent_then_layer(
    app_client: httpx.AsyncClient,
) -> None:
    """验证节点列表按父级与层级顺序返回。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    top = await make_node(
        app_client, dashboard_id=dashboard_id, body=node_body(client_key="t")
    )
    for index, layer in enumerate([5, 1]):
        body = node_body(client_key=f"c{index}", parent_id=top["id"])
        body["z_index"] = layer
        await app_client.post(
            f"{DASHBOARDS_URL}/{dashboard_id}/nodes", json=body
        )
    response = await app_client.get(
        NODES_URL, params={"dashboard_id": dashboard_id}
    )
    items = response.json()["data"]
    assert [item["z_index"] for item in items] == [0, 1, 5]


async def test_node_listing_can_filter_by_module_type_and_client_key(
    app_client: httpx.AsyncClient,
) -> None:
    """验证节点列表支持按模块类型与客户端键筛选。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    await make_node(
        app_client,
        dashboard_id=dashboard_id,
        body=node_body(module_type="text-block", client_key="title"),
    )
    first_card = node_body(module_type="info-card", client_key="a1")
    first_card["z_index"] = 1
    await make_node(app_client, dashboard_id=dashboard_id, body=first_card)
    second_card = node_body(module_type="info-card", client_key="a2")
    second_card["z_index"] = 2
    await make_node(app_client, dashboard_id=dashboard_id, body=second_card)
    by_type_res = await app_client.get(
        NODES_URL,
        params={"dashboard_id": dashboard_id, "module_type": "info-card"},
    )
    assert by_type_res.status_code == 200
    by_type = by_type_res.json()["data"]
    assert [item["client_key"] for item in by_type] == ["a1", "a2"]
    by_key_res = await app_client.get(
        NODES_URL,
        params={"dashboard_id": dashboard_id, "client_key": "a2"},
    )
    assert by_key_res.status_code == 200
    by_key = by_key_res.json()["data"]
    assert [item["client_key"] for item in by_key] == ["a2"]


async def test_a_missing_node_answers_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的节点时返回未找到及业务码。

    Args: app_client。
    """
    response = await app_client.get(f"{NODES_URL}/{uuid.uuid4()}")
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == 41003


async def test_a_zero_width_node_is_refused_by_the_schema(
    app_client: httpx.AsyncClient,
) -> None:
    """验证宽度为零的节点请求被参数校验拒绝。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    body = node_body()
    body["w"] = 0
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes", json=body
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_an_unknown_field_in_the_body_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证请求体包含未定义字段时被拒绝。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    body = node_body()
    body["zIndex"] = 3
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes", json=body
    )
    assert response.status_code == HTTP_BAD_REQUEST
