"""验证模块清单接口返回的模块目录、配置模式与绑定槽位契约。"""

import httpx
import pytest

from integration.dashboard_helpers import (
    HTTP_NOT_FOUND,
    MODULE_TYPES_URL,
    data_of,
)

pytestmark = pytest.mark.requires_postgres


async def test_the_listing_names_every_registered_module(
    app_client: httpx.AsyncClient,
) -> None:
    """验证清单接口返回全部已注册模块类型。

    Args: app_client。
    """
    response = await app_client.get(MODULE_TYPES_URL)
    types = {item["type"] for item in data_of(response)["modules"]}
    assert types == {
        "action-button",
        "bar-chart",
        "calendar-heat",
        "category-combo-chart",
        "clock",
        "container",
        "data-card",
        "data-table",
        "footer",
        "gauge-card",
        "geo-map",
        "header",
        "image-block",
        "info-card",
        "info-feed",
        "info-list",
        "nav-tabs",
        "pie-chart",
        "radar-chart",
        "report-view",
        "text-block",
        "trend-chart",
        "twin-2d-view",
        "twin-view",
        "wind-compass",
    }


async def test_the_listing_carries_the_catalog_version(
    app_client: httpx.AsyncClient,
) -> None:
    """验证模块清单接口返回目录版本号。

    Args: app_client。
    """
    response = await app_client.get(MODULE_TYPES_URL)
    assert data_of(response)["catalog_version"] == 1


async def test_a_single_module_carries_its_config_and_slots(
    app_client: httpx.AsyncClient,
) -> None:
    """验证单个模块详情返回名称、默认尺寸与绑定槽位列表。

    Args: app_client。
    """
    response = await app_client.get(f"{MODULE_TYPES_URL}/twin-view")
    module = data_of(response)
    assert module["display_name"] == "数字孪生"
    assert module["default_size"] == {
        "width": 1280,
        "height": 720,
        "min_width": 320,
        "min_height": 240,
    }
    assert [spec["key"] for spec in module["bindings"]] == [
        "animationValues",
        "modelEffectValues",
        "partValues",
        "partEffectValues",
        "anchorValues",
        "panelValues",
        "arrowValues",
        "flowValues",
        "partFieldValues",
    ]


def _config_field(response: httpx.Response, key: str) -> dict[str, object]:
    """按字段键获取配置项定义。

    Args: response, key。
    """
    fields = data_of(response)["config_schema"]
    found = [field for field in fields if field["key"] == key]
    assert found, f"config_schema 里没有 {key}"
    return found[0]


async def test_a_conditional_config_field_keeps_its_wire_name(
    app_client: httpx.AsyncClient,
) -> None:
    """验证条件配置项保留约定的显隐条件字段名。

    Args: app_client。
    """
    response = await app_client.get(f"{MODULE_TYPES_URL}/container")
    title = _config_field(response, "title")
    assert title["when"] == {"key": "showTitle", "in": [True]}


async def test_an_unregistered_type_answers_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询未注册模块类型时返回未找到错误。

    Args: app_client。
    """
    response = await app_client.get(f"{MODULE_TYPES_URL}/gauge-chart")
    assert response.status_code == HTTP_NOT_FOUND
    assert response.json()["code"] == 41012
