"""验证大屏接口的加载、元数据更新、版本并发保护、查询与校验契约。"""

import uuid

import httpx
import pytest

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    HTTP_CONFLICT,
    HTTP_CREATED,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    data_of,
    make_dashboard,
    make_node,
    make_project,
    node_body,
)

pytestmark = pytest.mark.requires_postgres


async def test_a_new_dashboard_starts_at_version_one_with_no_nodes(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建大屏初始版本为一且节点列表为空。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    assert (dashboard["row_version"], dashboard["schema_version"]) == (1, 1)
    assert dashboard["nodes"] == []


async def test_a_new_dashboard_takes_the_default_design_size(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建大屏采用默认设计画布尺寸。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    assert (dashboard["design_width"], dashboard["design_height"]) == (
        1920,
        1080,
    )


async def test_creating_under_a_missing_project_answers_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证在不存在的项目下创建大屏返回 404。Args: app_client。"""
    response = await app_client.post(
        DASHBOARDS_URL, json={"project_id": str(uuid.uuid4()), "name": "主屏"}
    )
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == 41001


async def test_loading_a_dashboard_returns_its_nodes_flat(
    app_client: httpx.AsyncClient,
) -> None:
    """验证加载大屏以扁平列表返回全部节点及父子关系。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    root = await make_node(app_client, dashboard_id=dashboard["id"])
    await make_node(
        app_client,
        dashboard_id=dashboard["id"],
        body=node_body(module_type="twin-view", parent_id=root["id"]),
    )
    response = await app_client.get(f"{DASHBOARDS_URL}/{dashboard['id']}")
    parents = [item["parent_id"] for item in data_of(response)["nodes"]]
    assert parents == [None, root["id"]]


async def test_two_loads_of_an_untouched_dashboard_are_identical(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未变更大屏的连续两次读取返回一致节点顺序。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    for index in range(3):
        await make_node(
            app_client,
            dashboard_id=dashboard["id"],
            body=node_body(client_key=f"n{index}"),
        )
    first = await app_client.get(f"{DASHBOARDS_URL}/{dashboard['id']}")
    second = await app_client.get(f"{DASHBOARDS_URL}/{dashboard['id']}")
    assert data_of(first)["nodes"] == data_of(second)["nodes"]


async def test_updating_metadata_advances_the_row_version(
    app_client: httpx.AsyncClient,
) -> None:
    """验证更新大屏元数据会推进大屏版本号。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    response = await app_client.patch(
        f"{DASHBOARDS_URL}/{dashboard['id']}", json={"name": "改名"}
    )
    assert data_of(response)["row_version"] == 2


async def test_the_document_format_version_moves_on_its_own(
    app_client: httpx.AsyncClient,
) -> None:
    """验证更新文档格式版本时同时推进大屏版本号。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    response = await app_client.patch(
        f"{DASHBOARDS_URL}/{dashboard['id']}", json={"schema_version": 2}
    )
    assert (
        data_of(response)["schema_version"],
        data_of(response)["row_version"],
    ) == (2, 2)


async def test_a_null_on_a_non_nullable_field_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏非空字段传入空值返回 400。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    response = await app_client.patch(
        f"{DASHBOARDS_URL}/{dashboard['id']}", json={"name": None}
    )
    assert response.status_code == 400


async def test_a_metadata_patch_with_a_stale_version_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证携带过期版本号更新元数据返回 409 且保留原值。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    url = f"{DASHBOARDS_URL}/{dashboard['id']}"
    first = await app_client.patch(
        url,
        json={
            "chrome_json": {"interactions": [1]},
            "expected_version": dashboard["row_version"],
        },
    )
    assert first.status_code == 200, first.text
    stale = await app_client.patch(
        url,
        json={
            "chrome_json": {"interactions": [2]},
            "expected_version": dashboard["row_version"],
        },
    )
    assert stale.status_code == HTTP_CONFLICT
    kept = await app_client.get(url)
    assert data_of(kept)["chrome_json"] == {"interactions": [1]}


async def test_a_metadata_patch_without_a_version_still_applies(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未携带版本号的元数据更新仍可向后兼容生效。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    response = await app_client.patch(
        f"{DASHBOARDS_URL}/{dashboard['id']}", json={"name": "改了名"}
    )
    assert response.status_code == 200
    assert data_of(response)["name"] == "改了名"


async def test_adding_a_node_advances_the_dashboard_version(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新增节点会推进所属大屏的版本号。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    await make_node(app_client, dashboard_id=dashboard["id"])
    response = await app_client.get(f"{DASHBOARDS_URL}/{dashboard['id']}")
    assert data_of(response)["row_version"] == 2


async def test_deleting_a_dashboard_takes_its_nodes_with_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除大屏会同时删除其下属节点。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    node = await make_node(app_client, dashboard_id=dashboard["id"])
    deleted = await app_client.delete(f"{DASHBOARDS_URL}/{dashboard['id']}")
    assert deleted.status_code == HTTP_NO_CONTENT
    response = await app_client.get(
        f"/api/v1/platform/dashboard-nodes/{node['id']}"
    )
    assert response.status_code == HTTP_NOT_FOUND


async def test_a_dashboard_listing_filters_by_project(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏列表支持按项目过滤。Args: app_client。"""
    kept = await make_project(app_client, "留下")
    other = await make_project(app_client, "别的")
    await make_dashboard(app_client, project_id=kept, name="甲")
    await make_dashboard(app_client, project_id=other, name="乙")
    response = await app_client.get(DASHBOARDS_URL, params={"project_id": kept})
    assert [item["name"] for item in response.json()["data"]["items"]] == ["甲"]


async def test_a_clean_dashboard_validates_without_issues(
    app_client: httpx.AsyncClient,
) -> None:
    """验证合法大屏执行校验返回通过且无问题列表。Args: app_client。"""
    project_id = await make_project(app_client)
    dashboard = await make_dashboard(app_client, project_id=project_id)
    await make_node(app_client, dashboard_id=dashboard["id"])
    response = await app_client.post(
        f"{DASHBOARDS_URL}/{dashboard['id']}:validate"
    )
    assert data_of(response)["is_valid"] is True
    assert data_of(response)["issues"] == []


async def test_a_dashboard_search_matches_on_the_name(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏列表搜索支持按名称匹配。Args: app_client。"""
    project_id = await make_project(app_client)
    await make_dashboard(app_client, project_id=project_id, name="能耗总览")
    await make_dashboard(app_client, project_id=project_id, name="设备详情")
    response = await app_client.get(DASHBOARDS_URL, params={"q": "能耗"})
    assert [item["name"] for item in response.json()["data"]["items"]] == [
        "能耗总览"
    ]


@pytest.mark.parametrize(
    ("keyword", "expected"),
    [("%", ["负荷率%"]), ("1_号", ["1_号线"])],
    ids=["percent", "underscore"],
)
async def test_a_dashboard_search_takes_wildcards_literally(
    app_client: httpx.AsyncClient, keyword: str, expected: list[str]
) -> None:
    """验证大屏搜索中的通配符按字面字符匹配。

    Args: app_client, keyword, expected。
    """
    project_id = await make_project(app_client)
    for name in ("负荷率%", "1_号线", "1x号线"):
        await make_dashboard(app_client, project_id=project_id, name=name)
    response = await app_client.get(DASHBOARDS_URL, params={"q": keyword})
    names = [item["name"] for item in response.json()["data"]["items"]]
    assert names == expected


async def test_a_listing_that_matches_nothing_returns_an_empty_page(
    app_client: httpx.AsyncClient,
) -> None:
    """验证无匹配大屏时返回空列表与零总数。Args: app_client。"""
    response = await app_client.get(DASHBOARDS_URL, params={"q": "没有这块屏"})
    assert response.json()["data"]["items"] == []
    assert response.json()["data"]["total"] == 0


async def test_a_project_listing_that_matches_nothing_is_empty(
    app_client: httpx.AsyncClient,
) -> None:
    """验证无匹配项目时返回空列表。Args: app_client。"""
    response = await app_client.get(
        "/api/v1/platform/dashboard-projects", params={"q": "没有这个项目"}
    )
    assert response.json()["data"]["items"] == []


async def test_the_creation_endpoint_answers_created(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建大屏接口返回 201 状态码。Args: app_client。"""
    project_id = await make_project(app_client)
    response = await app_client.post(
        DASHBOARDS_URL, json={"project_id": project_id, "name": "主屏"}
    )
    assert response.status_code == HTTP_CREATED
