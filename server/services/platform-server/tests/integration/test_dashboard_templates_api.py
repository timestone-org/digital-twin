"""验证大屏模板另存为、分类查询、删除及跨项目实例化契约。"""

import uuid
from typing import Any

import httpx
import pytest
from conftest import SEEDED_SOURCE_ID, SignHeaders

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    HTTP_CREATED,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    data_of,
    make_dashboard,
    make_project,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)
from platform_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

TEMPLATES_URL = f"{API_PREFIX}/dashboard-templates"  # 模板接口路由前缀
HTTP_OK = 200  # 请求成功状态码
HTTP_FORBIDDEN = 403  # 权限不足状态码
KNOWN_KEY = f"{SEEDED_SOURCE_ID}:outlet_temp"  # 已存在的测试点位键
MISSING_KEY = f"{SEEDED_SOURCE_ID}:nowhere"  # 不存在的测试点位键
MISSING_ID = "00000000-0000-7000-8000-000000000000"  # 不存在的测试标识
THUMBNAIL = "data:image/png;base64,iVBORw0KGgo="  # 初始测试缩略图数据
LATER_THUMBNAIL = "data:image/png;base64,AAAA"  # 变更后的测试缩略图数据
TEMPLATE_NAME = "光伏总览模板"  # 默认测试模板名称
TEMPLATE_NOT_FOUND = 41015  # 模板不存在业务错误码
EDITOR = (DASHBOARD_VIEW, DASHBOARD_EDIT)  # 仅含查看与编辑的权限集
BINDING = {  # 默认实时绑定示例
    "field_key": "anchorValues[0].value",
    "source_kind": "opcua",
    "node_key": KNOWN_KEY,
}


def page_of(response: httpx.Response) -> list[dict[str, Any]]:
    """提取分页响应中的条目列表。

    Args: response。
    """
    items = data_of(response)["items"]
    assert isinstance(items, list)
    return items


async def source_screen(client: httpx.AsyncClient) -> dict[str, Any]:
    """创建包含页头与实时绑定节点的测试源大屏。

    Args: client。
    """
    project_id = await make_project(client)
    screen = await make_dashboard(
        client, project_id=project_id, name="光伏总览"
    )
    top_id = str(uuid.uuid4())
    await client.post(
        f"{DASHBOARDS_URL}/{screen['id']}:replace-layout",
        json={
            "expected_version": 1,
            "nodes": [
                {
                    "id": top_id,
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
                    "parent_id": top_id,
                    "x": 10,
                    "y": 20,
                    "w": 400,
                    "h": 300,
                    "bindings": [BINDING],
                },
            ],
        },
    )
    return screen


async def put_thumbnail(
    client: httpx.AsyncClient, dashboard_id: str, data: str = THUMBNAIL
) -> None:
    """为指定大屏保存缩略图数据。

    Args: client, dashboard_id, data。
    """
    response = await client.put(
        f"{DASHBOARDS_URL}/{dashboard_id}/thumbnail", json={"data": data}
    )
    assert response.status_code == HTTP_OK


async def save_as_template(
    client: httpx.AsyncClient,
    dashboard_id: str,
    name: str = TEMPLATE_NAME,
    category: str = "光伏",
) -> dict[str, Any]:
    """将指定大屏另存为模板并返回详情。

    Args: client, dashboard_id, name, category。
    """
    response = await client.post(
        TEMPLATES_URL,
        json={
            "source_dashboard_id": dashboard_id,
            "name": name,
            "category": category,
        },
    )
    assert response.status_code == HTTP_CREATED
    return data_of(response)


async def wall_entry(
    client: httpx.AsyncClient,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """创建源大屏并另存为模板，返回二者数据。

    Args: client。
    """
    source = await source_screen(client)
    return source, await save_as_template(client, str(source["id"]))


async def instantiate(
    client: httpx.AsyncClient,
    template_id: str,
    project_id: str,
    name: str | None = None,
) -> httpx.Response:
    """调用模板实例化接口在目标项目创建大屏。

    Args: client, template_id, project_id, name。
    """
    body: dict[str, Any] = {"target_project_id": project_id}
    if name is not None:
        body["name"] = name
    return await client.post(
        f"{TEMPLATES_URL}/{template_id}:instantiate", json=body
    )


async def dangling_entry(
    client: httpx.AsyncClient,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """创建包含缺失点位绑定的源大屏及其模板。

    Args: client。
    """
    source = await source_screen(client)
    exported = await client.post(f"{DASHBOARDS_URL}/{source['id']}:export")
    package = data_of(exported)
    package["nodes"][1]["bindings"][0]["node_key"] = MISSING_KEY
    imported = await client.post(
        f"{DASHBOARDS_URL}:import",
        json={"project_id": source["project_id"], "payload": package},
    )
    screen = data_of(imported)
    return screen, await save_as_template(client, str(screen["id"]))


def bound_keys(payload: dict[str, Any]) -> list[str]:
    """提取大屏载荷中全部绑定的点位键列表。

    Args: payload。
    """
    return [
        binding["node_key"]
        for node in payload["nodes"]
        for binding in node["bindings"]
    ]


async def test_saving_a_screen_as_a_template_reports_where_it_came_from(
    app_client: httpx.AsyncClient,
) -> None:
    """验证另存为模板后返回来源项目标识与模板名称。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    assert template["source_project_id"] == source["project_id"]
    assert template["name"] == TEMPLATE_NAME


async def test_a_new_template_points_at_itself_in_the_location_header(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建模板响应携带指向自身的位置响应头。

    Args: app_client。
    """
    source = await source_screen(app_client)
    response = await app_client.post(
        TEMPLATES_URL,
        json={"source_dashboard_id": source["id"], "name": "模板"},
    )
    created = data_of(response)
    assert response.headers["Location"] == f"{TEMPLATES_URL}/{created['id']}"


async def test_the_template_package_is_what_exporting_the_screen_gives(
    app_client: httpx.AsyncClient,
) -> None:
    """验证模板保存的载荷与源大屏导出结果一致。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    exported = await app_client.post(f"{DASHBOARDS_URL}/{source['id']}:export")
    assert template["payload"] == data_of(exported)


async def test_the_template_takes_a_copy_of_the_source_thumbnail(
    app_client: httpx.AsyncClient,
) -> None:
    """验证另存为模板时会同步保存源大屏当时的缩略图。

    Args: app_client。
    """
    source = await source_screen(app_client)
    bare = await save_as_template(app_client, str(source["id"]), "无图")
    await put_thumbnail(app_client, str(source["id"]))
    covered = await save_as_template(app_client, str(source["id"]), "有图")
    assert (bare["thumbnail"], covered["thumbnail"]) == (None, THUMBNAIL)


async def test_the_copied_thumbnail_does_not_follow_the_source_later(
    app_client: httpx.AsyncClient,
) -> None:
    """验证源大屏后续更新缩略图不影响已保存模板的封面。

    Args: app_client。
    """
    source = await source_screen(app_client)
    await put_thumbnail(app_client, str(source["id"]))
    template = await save_as_template(app_client, str(source["id"]))
    await put_thumbnail(app_client, str(source["id"]), LATER_THUMBNAIL)
    again = await app_client.get(f"{TEMPLATES_URL}/{template['id']}")
    assert data_of(again)["thumbnail"] == THUMBNAIL


async def test_saving_a_template_leaves_the_source_screen_untouched(
    app_client: httpx.AsyncClient,
) -> None:
    """验证另存为模板不会修改源大屏内容。

    Args: app_client。
    """
    source = await source_screen(app_client)
    before = await app_client.get(f"{DASHBOARDS_URL}/{source['id']}")
    await save_as_template(app_client, str(source["id"]))
    after = await app_client.get(f"{DASHBOARDS_URL}/{source['id']}")
    assert data_of(after) == data_of(before)


async def test_saving_from_a_screen_that_is_not_there_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证从不存在的大屏创建模板时返回未找到错误。

    Args: app_client。
    """
    response = await app_client.post(
        TEMPLATES_URL, json={"source_dashboard_id": MISSING_ID, "name": "模板"}
    )
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == 41002


async def test_an_editor_cannot_add_to_the_template_wall(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的调用方无法创建模板。

    Args: app_client, sign。
    """
    source = await source_screen(app_client)
    response = await app_client.post(
        TEMPLATES_URL,
        json={"source_dashboard_id": source["id"], "name": "模板"},
        headers=sign(EDITOR),
    )
    assert response.status_code == HTTP_FORBIDDEN


async def test_replaying_one_key_saves_a_single_template(
    app_client: httpx.AsyncClient,
) -> None:
    """验证相同幂等键重复创建仅生成一条模板记录。

    Args: app_client。
    """
    source = await source_screen(app_client)
    body = {"source_dashboard_id": source["id"], "name": "模板"}
    headers = {"Idempotency-Key": "save-once"}
    first = await app_client.post(TEMPLATES_URL, json=body, headers=headers)
    second = await app_client.post(TEMPLATES_URL, json=body, headers=headers)
    assert data_of(second)["id"] == data_of(first)["id"]
    assert len(page_of(await app_client.get(TEMPLATES_URL))) == 1


async def test_the_wall_is_empty_before_anyone_saves_a_template(
    app_client: httpx.AsyncClient,
) -> None:
    """验证尚无模板时模板列表返回空集合。

    Args: app_client。
    """
    response = await app_client.get(TEMPLATES_URL)
    assert response.status_code == HTTP_OK
    assert page_of(response) == []


async def test_a_listed_template_never_carries_the_package(
    app_client: httpx.AsyncClient,
) -> None:
    """验证模板列表项不包含完整模板载荷字段。

    Args: app_client。
    """
    await wall_entry(app_client)
    assert "payload" not in page_of(await app_client.get(TEMPLATES_URL))[0]


async def test_a_listed_template_carries_what_the_wall_renders(
    app_client: httpx.AsyncClient,
) -> None:
    """验证模板列表项返回名称、分类与缩略图字段。

    Args: app_client。
    """
    source = await source_screen(app_client)
    await put_thumbnail(app_client, str(source["id"]))
    await save_as_template(app_client, str(source["id"]))
    listed = page_of(await app_client.get(TEMPLATES_URL))[0]
    assert (listed["name"], listed["category"], listed["thumbnail"]) == (
        TEMPLATE_NAME,
        "光伏",
        THUMBNAIL,
    )


async def test_filtering_by_category_leaves_the_other_shelves_out(
    app_client: httpx.AsyncClient,
) -> None:
    """验证按分类筛选模板仅返回匹配分类的记录。

    Args: app_client。
    """
    source = await source_screen(app_client)
    await save_as_template(app_client, str(source["id"]), "光伏一")
    await save_as_template(app_client, str(source["id"]), "储能一", "储能")
    listed = page_of(
        await app_client.get(TEMPLATES_URL, params={"category": "储能"})
    )
    assert [item["name"] for item in listed] == ["储能一"]


async def test_an_unknown_category_lists_nothing_rather_than_everything(
    app_client: httpx.AsyncClient,
) -> None:
    """验证按不存在的分类筛选模板返回空列表。

    Args: app_client。
    """
    await wall_entry(app_client)
    listed = await app_client.get(TEMPLATES_URL, params={"category": "风电"})
    assert page_of(listed) == []


async def test_the_wall_pages_and_reports_the_whole_count(
    app_client: httpx.AsyncClient,
) -> None:
    """验证模板列表分页生效并返回总条数。

    Args: app_client。
    """
    source = await source_screen(app_client)
    for index in range(3):
        await save_as_template(app_client, str(source["id"]), f"模板{index}")
    response = await app_client.get(TEMPLATES_URL, params={"size": 2})
    assert len(page_of(response)) == 2
    assert data_of(response)["total"] == 3


async def test_a_viewer_can_browse_the_wall(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具查看权限的调用方可浏览模板列表。

    Args: app_client, sign。
    """
    response = await app_client.get(
        TEMPLATES_URL, headers=sign([DASHBOARD_VIEW])
    )
    assert response.status_code == HTTP_OK


async def test_reading_a_template_gives_the_whole_package(
    app_client: httpx.AsyncClient,
) -> None:
    """验证模板详情接口返回完整节点载荷。

    Args: app_client。
    """
    _, template = await wall_entry(app_client)
    response = await app_client.get(f"{TEMPLATES_URL}/{template['id']}")
    assert response.status_code == HTTP_OK
    assert len(data_of(response)["payload"]["nodes"]) == 2


async def test_reading_a_template_that_is_not_there_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的模板返回未找到及业务错误码。

    Args: app_client。
    """
    response = await app_client.get(f"{TEMPLATES_URL}/{MISSING_ID}")
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == TEMPLATE_NOT_FOUND


async def test_a_deleted_template_leaves_the_wall(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除模板后其不再出现在模板列表中。

    Args: app_client。
    """
    _, template = await wall_entry(app_client)
    removed = await app_client.delete(f"{TEMPLATES_URL}/{template['id']}")
    assert removed.status_code == HTTP_NO_CONTENT
    assert page_of(await app_client.get(TEMPLATES_URL)) == []


async def test_deleting_a_template_that_is_not_there_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除不存在的模板返回未找到及业务错误码。

    Args: app_client。
    """
    response = await app_client.delete(f"{TEMPLATES_URL}/{MISSING_ID}")
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == TEMPLATE_NOT_FOUND


async def test_an_editor_cannot_take_a_template_off_the_wall(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的调用方无法删除模板。

    Args: app_client, sign。
    """
    _, template = await wall_entry(app_client)
    response = await app_client.delete(
        f"{TEMPLATES_URL}/{template['id']}", headers=sign(EDITOR)
    )
    assert response.status_code == HTTP_FORBIDDEN


async def test_deleting_a_template_leaves_the_screens_it_made_alone(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除模板不影响已实例化的大屏。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    made = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    await app_client.delete(f"{TEMPLATES_URL}/{template['id']}")
    still = await app_client.get(f"{DASHBOARDS_URL}/{data_of(made)['id']}")
    assert still.status_code == HTTP_OK


async def test_a_template_outlives_the_screen_it_came_from(
    app_client: httpx.AsyncClient,
) -> None:
    """验证源大屏删除后模板仍可正常实例化。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    await app_client.delete(f"{DASHBOARDS_URL}/{source['id']}")
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    assert response.status_code == HTTP_CREATED


async def test_instantiating_lands_a_new_screen_in_the_named_project(
    app_client: httpx.AsyncClient,
) -> None:
    """验证模板可在指定目标项目中生成完整大屏。

    Args: app_client。
    """
    _, template = await wall_entry(app_client)
    elsewhere = await make_project(app_client, name="储能")
    response = await instantiate(app_client, str(template["id"]), elsewhere)
    made = data_of(response)
    assert response.status_code == HTTP_CREATED
    assert made["project_id"] == elsewhere
    assert len(made["nodes"]) == 2


async def test_a_new_screen_points_at_itself_in_the_location_header(
    app_client: httpx.AsyncClient,
) -> None:
    """验证实例化生成的大屏响应携带位置响应头。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    made = data_of(response)
    assert response.headers["Location"] == f"{DASHBOARDS_URL}/{made['id']}"


async def test_an_instantiated_screen_is_named_after_the_template(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未指定新名称时实例化大屏默认沿用模板名称。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    assert data_of(response)["name"] == TEMPLATE_NAME


async def test_an_instantiated_screen_can_be_named_on_the_way_in(
    app_client: httpx.AsyncClient,
) -> None:
    """验证实例化大屏时支持自定义新名称。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"]), "二号屏"
    )
    assert data_of(response)["name"] == "二号屏"


async def test_an_instantiated_screen_gets_its_own_identifiers(
    app_client: httpx.AsyncClient,
) -> None:
    """验证实例化大屏及其节点均分配独立标识。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    original = await app_client.get(f"{DASHBOARDS_URL}/{source['id']}")
    made = data_of(response)
    assert made["id"] != source["id"]
    assert {node["id"] for node in made["nodes"]}.isdisjoint(
        {node["id"] for node in data_of(original)["nodes"]}
    )


async def test_instantiating_twice_gives_two_independent_screens(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复实例化同一模板生成两张独立大屏。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    project_id = str(source["project_id"])
    first = await instantiate(app_client, str(template["id"]), project_id)
    second = await instantiate(app_client, str(template["id"]), project_id)
    assert data_of(first)["id"] != data_of(second)["id"]


async def test_an_instantiated_screen_carries_the_bindings(
    app_client: httpx.AsyncClient,
) -> None:
    """验证实例化大屏保留模板中的点位绑定。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    assert bound_keys(data_of(response)) == [KNOWN_KEY]


async def test_a_resolvable_template_reports_nothing_unresolved(
    app_client: httpx.AsyncClient,
) -> None:
    """验证绑定均有效时实例化返回的未解析列表为空。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    assert data_of(response)["unresolved_bindings"] == []


async def test_a_binding_to_a_missing_point_is_reported_not_dropped(
    app_client: httpx.AsyncClient,
) -> None:
    """验证指向缺失点位的绑定在实例化结果中逐条上报。

    Args: app_client。
    """
    source, template = await dangling_entry(app_client)
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    assert data_of(response)["unresolved_bindings"] == [
        {
            "node_key": MISSING_KEY,
            "field_key": "anchorValues[0].value",
            "source_kind": "opcua",
            "reason": "point_not_found",
        }
    ]


async def test_a_reported_binding_is_still_written_to_the_new_screen(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已上报的缺失点位绑定仍保留在新建大屏中。

    Args: app_client。
    """
    source, template = await dangling_entry(app_client)
    response = await instantiate(
        app_client, str(template["id"]), str(source["project_id"])
    )
    assert bound_keys(data_of(response)) == [MISSING_KEY]


async def test_instantiating_a_template_that_is_not_there_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证实例化不存在的模板返回未找到及业务错误码。

    Args: app_client。
    """
    project_id = await make_project(app_client)
    response = await instantiate(app_client, MISSING_ID, project_id)
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == TEMPLATE_NOT_FOUND


async def test_instantiating_into_a_project_that_is_not_there_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证实例化到不存在的目标项目返回未找到错误。

    Args: app_client。
    """
    _, template = await wall_entry(app_client)
    response = await instantiate(app_client, str(template["id"]), MISSING_ID)
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == 41001


async def test_a_refused_instantiation_leaves_no_screen_behind(
    app_client: httpx.AsyncClient,
) -> None:
    """验证实例化失败后不会产生残留大屏记录。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    await instantiate(app_client, str(template["id"]), MISSING_ID)
    listed = await app_client.get(
        DASHBOARDS_URL, params={"project_id": source["project_id"]}
    )
    assert listed.json()["data"]["total"] == 1


async def test_an_editor_cannot_instantiate_a_template(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅具编辑权限的调用方无法实例化模板。

    Args: app_client, sign。
    """
    source, template = await wall_entry(app_client)
    response = await app_client.post(
        f"{TEMPLATES_URL}/{template['id']}:instantiate",
        json={"target_project_id": source["project_id"]},
        headers=sign(EDITOR),
    )
    assert response.status_code == HTTP_FORBIDDEN


async def test_replaying_one_key_instantiates_a_single_screen(
    app_client: httpx.AsyncClient,
) -> None:
    """验证相同幂等键重复实例化仅创建一张大屏。

    Args: app_client。
    """
    source, template = await wall_entry(app_client)
    url = f"{TEMPLATES_URL}/{template['id']}:instantiate"
    body = {"target_project_id": source["project_id"]}
    headers = {"Idempotency-Key": "instantiate-once"}
    first = await app_client.post(url, json=body, headers=headers)
    second = await app_client.post(url, json=body, headers=headers)
    assert data_of(second)["id"] == data_of(first)["id"]
