"""验证大屏项目增删改查、幂等创建、查询筛选与空值校验契约。"""

import uuid

import httpx
import pytest

from integration.dashboard_helpers import (
    HTTP_CONFLICT,
    HTTP_CREATED,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    PROJECTS_URL,
    data_of,
    make_dashboard,
    make_project,
)

pytestmark = pytest.mark.requires_postgres


async def test_a_created_project_comes_back_with_zero_dashboards(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建项目默认大屏数量为零。

    Args: app_client。
    """
    response = await app_client.post(PROJECTS_URL, json={"name": "光伏一期"})
    assert response.status_code == HTTP_CREATED
    assert data_of(response)["dashboard_count"] == 0


async def test_creation_answers_with_a_location_header(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建项目响应携带资源位置响应头。

    Args: app_client。
    """
    response = await app_client.post(PROJECTS_URL, json={"name": "光伏一期"})
    project_id = data_of(response)["id"]
    assert response.headers["Location"] == f"{PROJECTS_URL}/{project_id}"


async def test_the_same_idempotency_key_creates_one_project(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复幂等键仅创建一个项目并返回同一标识。

    Args: app_client。
    """
    headers = {"Idempotency-Key": "project-once"}
    first = await app_client.post(
        PROJECTS_URL, json={"name": "光伏一期"}, headers=headers
    )
    second = await app_client.post(
        PROJECTS_URL, json={"name": "光伏一期"}, headers=headers
    )
    assert data_of(first)["id"] == data_of(second)["id"]


async def test_a_missing_project_answers_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的项目时返回未找到状态码。

    Args: app_client。
    """
    response = await app_client.get(f"{PROJECTS_URL}/{uuid.uuid4()}")
    assert response.status_code == HTTP_NOT_FOUND


async def test_the_not_found_body_carries_the_domain_error_code(
    app_client: httpx.AsyncClient,
) -> None:
    """验证项目未找到响应携带约定的业务错误码。

    Args: app_client。
    """
    response = await app_client.get(f"{PROJECTS_URL}/{uuid.uuid4()}")
    assert response.json()["code"] == 41001


async def test_a_patch_only_touches_the_fields_it_carries(
    app_client: httpx.AsyncClient,
) -> None:
    """验证局部更新项目仅修改请求体传入的字段。

    Args: app_client。
    """
    project_id = await make_project(app_client, "光伏一期")
    response = await app_client.patch(
        f"{PROJECTS_URL}/{project_id}", json={"description": "第一期"}
    )
    assert data_of(response)["name"] == "光伏一期"
    assert data_of(response)["description"] == "第一期"


async def test_a_project_listing_counts_its_dashboards(
    app_client: httpx.AsyncClient,
) -> None:
    """验证项目列表返回各项目下的大屏数量。

    Args: app_client。
    """
    project_id = await make_project(app_client, "光伏一期")
    await make_dashboard(app_client, project_id=project_id)
    response = await app_client.get(PROJECTS_URL, params={"q": "光伏"})
    items = response.json()["data"]["items"]
    assert [item["dashboard_count"] for item in items] == [1]


async def test_a_project_search_takes_wildcards_literally(
    app_client: httpx.AsyncClient,
) -> None:
    """验证项目搜索关键词中的通配符按字面匹配。

    Args: app_client。
    """
    await make_project(app_client, "1_号项目")
    await make_project(app_client, "1x号项目")
    response = await app_client.get(PROJECTS_URL, params={"q": "1_号"})
    names = [item["name"] for item in response.json()["data"]["items"]]
    assert names == ["1_号项目"]


async def test_a_project_with_dashboards_refuses_to_be_deleted(
    app_client: httpx.AsyncClient,
) -> None:
    """验证包含大屏的项目拒绝删除并返回冲突。

    Args: app_client。
    """
    project_id = await make_project(app_client)
    await make_dashboard(app_client, project_id=project_id)
    response = await app_client.delete(f"{PROJECTS_URL}/{project_id}")
    assert response.status_code == HTTP_CONFLICT
    assert response.json()["code"] == 41008


async def test_an_empty_project_deletes_cleanly(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空项目可成功删除并返回无内容状态。

    Args: app_client。
    """
    project_id = await make_project(app_client)
    response = await app_client.delete(f"{PROJECTS_URL}/{project_id}")
    assert response.status_code == HTTP_NO_CONTENT


async def test_an_unsupported_sort_field_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证使用不支持的排序字段时返回参数错误。

    Args: app_client。
    """
    response = await app_client.get(PROJECTS_URL, params={"sort": "theme_json"})
    assert response.status_code == 400


@pytest.mark.parametrize("field", ["name", "theme_json", "brand_json"])
async def test_a_null_on_a_non_nullable_field_is_refused(
    app_client: httpx.AsyncClient, field: str
) -> None:
    """验证将非空字段更新为空值时返回参数错误。

    Args: app_client, field。
    """
    project_id = await make_project(app_client)
    response = await app_client.patch(
        f"{PROJECTS_URL}/{project_id}", json={field: None}
    )
    assert response.status_code == 400


async def test_a_null_on_a_nullable_field_clears_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证将可空字段更新为空值时成功清空该字段。

    Args: app_client。
    """
    project_id = await make_project(app_client)
    await app_client.patch(
        f"{PROJECTS_URL}/{project_id}", json={"description": "第一期"}
    )
    response = await app_client.patch(
        f"{PROJECTS_URL}/{project_id}", json={"description": None}
    )
    assert data_of(response)["description"] is None
