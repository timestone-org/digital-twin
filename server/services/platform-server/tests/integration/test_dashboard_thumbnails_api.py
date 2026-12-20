"""验证大屏缩略图的写入、覆盖、读取、大小限制与级联清理契约。"""

import uuid

import httpx
import pytest

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    data_of,
    make_dashboard,
    make_project,
)
from platform_server.apps.dashboard.models.thumbnail import (
    MAX_THUMBNAIL_CHARS,
)

pytestmark = pytest.mark.requires_postgres

HTTP_OK = 200  # 请求成功状态码
HTTP_PAYLOAD_TOO_LARGE = 413  # 载荷超限状态码
PREFIX = "data:image/png;base64,"  # 缩略图数据协议前缀
SHOT = f"{PREFIX}AAAA"  # 初始测试缩略图数据
ANOTHER_SHOT = f"{PREFIX}BBBB"  # 覆盖测试缩略图数据
THUMBNAIL_NOT_FOUND = 41017  # 缩略图不存在业务错误码
THUMBNAIL_TOO_LARGE = 41018  # 缩略图超限业务错误码
DASHBOARD_NOT_FOUND = 41002  # 大屏不存在业务错误码


def thumbnail_url(dashboard_id: str) -> str:
    """构造指定大屏的缩略图接口路径。

    Args: dashboard_id。
    """
    return f"{DASHBOARDS_URL}/{dashboard_id}/thumbnail"


async def make_screen(client: httpx.AsyncClient) -> str:
    """创建测试项目与大屏并返回大屏标识。

    Args: client。
    """
    project_id = await make_project(client)
    dashboard = await make_dashboard(client, project_id=project_id)
    return str(dashboard["id"])


async def test_a_stored_thumbnail_reads_back_unchanged(
    app_client: httpx.AsyncClient,
) -> None:
    """验证写入的缩略图可原样读取。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    await app_client.put(thumbnail_url(dashboard_id), json={"data": SHOT})
    response = await app_client.get(thumbnail_url(dashboard_id))
    assert data_of(response)["data"] == SHOT


async def test_writing_twice_replaces_the_picture(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复写入缩略图会覆盖旧内容并返回新数据。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    await app_client.put(thumbnail_url(dashboard_id), json={"data": SHOT})
    second = await app_client.put(
        thumbnail_url(dashboard_id), json={"data": ANOTHER_SHOT}
    )
    assert second.status_code == HTTP_OK
    assert data_of(second)["data"] == ANOTHER_SHOT


async def test_a_screen_without_a_picture_answers_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证读取无缩略图的大屏返回未找到及缺图错误码。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    response = await app_client.get(thumbnail_url(dashboard_id))
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == THUMBNAIL_NOT_FOUND


async def test_a_missing_screen_is_told_apart_from_a_missing_picture(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏不存在与缩略图不存在返回不同业务错误码。

    Args: app_client。
    """
    response = await app_client.get(thumbnail_url(str(uuid.uuid4())))
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == DASHBOARD_NOT_FOUND


async def test_an_oversized_picture_is_refused_with_payload_too_large(
    app_client: httpx.AsyncClient,
) -> None:
    """验证超过大小上限的缩略图返回载荷过大错误。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    oversized = PREFIX + "A" * (MAX_THUMBNAIL_CHARS - len(PREFIX) + 1)
    response = await app_client.put(
        thumbnail_url(dashboard_id), json={"data": oversized}
    )
    assert response.status_code == HTTP_PAYLOAD_TOO_LARGE
    assert response.json()["code"] == THUMBNAIL_TOO_LARGE


async def test_a_picture_at_the_limit_still_goes_in(
    app_client: httpx.AsyncClient,
) -> None:
    """验证恰好达到大小上限的缩略图可成功保存。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    exact = PREFIX + "A" * (MAX_THUMBNAIL_CHARS - len(PREFIX))
    response = await app_client.put(
        thumbnail_url(dashboard_id), json={"data": exact}
    )
    assert response.status_code == HTTP_OK


async def test_writing_to_a_missing_screen_answers_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证向不存在的大屏写入缩略图返回未找到错误。

    Args: app_client。
    """
    response = await app_client.put(
        thumbnail_url(str(uuid.uuid4())), json={"data": SHOT}
    )
    assert response.status_code == HTTP_NOT_FOUND


async def test_deleting_the_screen_takes_the_picture_with_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除大屏后其缩略图同步不可读取。

    Args: app_client。
    """
    dashboard_id = await make_screen(app_client)
    await app_client.put(thumbnail_url(dashboard_id), json={"data": SHOT})
    removed = await app_client.delete(f"{DASHBOARDS_URL}/{dashboard_id}")
    assert removed.status_code == HTTP_NO_CONTENT
    response = await app_client.get(thumbnail_url(dashboard_id))
    assert response.status_code == HTTP_NOT_FOUND


async def test_the_list_says_which_screens_have_a_picture(
    app_client: httpx.AsyncClient,
) -> None:
    """验证大屏列表准确标记各记录是否拥有缩略图。

    Args: app_client。
    """
    project_id = await make_project(app_client)
    pictured = await make_dashboard(
        app_client, project_id=project_id, name="有图"
    )
    bare = await make_dashboard(app_client, project_id=project_id, name="无图")
    await app_client.put(
        thumbnail_url(str(pictured["id"])), json={"data": SHOT}
    )

    response = await app_client.get(
        DASHBOARDS_URL, params={"project_id": project_id}
    )

    flags = {
        item["id"]: item["has_thumbnail"] for item in data_of(response)["items"]
    }
    assert flags == {str(pictured["id"]): True, str(bare["id"]): False}
