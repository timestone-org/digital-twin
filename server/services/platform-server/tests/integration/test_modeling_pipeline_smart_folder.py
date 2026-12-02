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
    return {
        "format_version": "1.0",
        "nodes": [node("source", operator, room_id=str(uuid.uuid4()))],
        "edges": [],
    }


async def test_hvac_folder_filters_before_pagination(
    app_client: httpx.AsyncClient,
) -> None:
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
