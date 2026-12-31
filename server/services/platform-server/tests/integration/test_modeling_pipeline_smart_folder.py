"""空调智能文件夹按图的取数算子筛选，并在筛选后分页。"""

import uuid

import httpx
import pytest

from integration.modeling_helpers import (
    PIPELINES,
    create_pipeline,
    data_of,
    node,
)

pytestmark = pytest.mark.requires_postgres


def _source(operator: str) -> dict[str, object]:
    """构建仅含指定取数算子的测试图。Args: operator。"""
    return {
        "format_version": "1.0",
        "nodes": [node("source", operator, room_id=str(uuid.uuid4()))],
        "edges": [],
    }


async def test_hvac_folder_filters_before_pagination(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空调智能文件夹筛选先于分页与检索生效。Args: app_client。"""
    await create_pipeline(app_client, "a-ordinary")
    await create_pipeline(app_client, "b-start", _source("hvac_startup_source"))
    await create_pipeline(app_client, "c-stop", _source("hvac_shutdown_source"))
    first = data_of(
        await app_client.get(PIPELINES, params={"folder": "hvac", "size": 1})
    )
    assert first["total"] == 2
    assert [row["code"] for row in first["items"]] == ["b-start"]
    second = data_of(
        await app_client.get(
            PIPELINES, params={"folder": "hvac", "size": 1, "page": 2}
        )
    )
    assert second["total"] == 2
    assert [row["code"] for row in second["items"]] == ["c-stop"]
    searched = data_of(
        await app_client.get(
            PIPELINES, params={"folder": "hvac", "q": "ordinary"}
        )
    )
    assert searched["total"] == 0
    assert (
        await app_client.get(PIPELINES, params={"folder": "other"})
    ).status_code == 400


async def test_room_filter_matches_imported_graph_regardless_of_code(
    app_client: httpx.AsyncClient,
) -> None:
    """验证房间筛选基于图配置匹配而非流程编码。Args: app_client。"""
    room = str(uuid.uuid4())
    for code, operator in (
        ("imported", "hvac_startup_source"),
        ("external", "hvac_shutdown_source"),
    ):
        graph = {
            "format_version": "1.0",
            "nodes": [node("source", operator, room_id=room)],
            "edges": [],
        }
        await create_pipeline(app_client, code, graph)
    await create_pipeline(
        app_client, "unrelated", _source("hvac_startup_source")
    )
    page = data_of(
        await app_client.get(
            PIPELINES, params={"hvac_room_id": room, "size": 1}
        )
    )
    assert page["total"] == 2
    assert [item["code"] for item in page["items"]] == ["external"]
