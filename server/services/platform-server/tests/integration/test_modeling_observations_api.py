"""从公开编辑入口验证观察图兼容与修订保护。"""

from typing import Any

import httpx

from integration.modeling_helpers import (
    HTTP_CONFLICT,
    HTTP_OK,
    PIPELINES,
    create_pipeline,
    data_of,
    linear_graph,
)


async def test_old_open_editor_cannot_replace_an_attached_chart(
    app_client: httpx.AsyncClient,
) -> None:
    """验证旧编辑器无法覆盖观察图且修订号保护生效。Args: app_client。"""
    old_graph = linear_graph("energy")
    created = await create_pipeline(app_client, "observe-conflict", old_graph)
    url = f"{PIPELINES}/{created['id']}"
    await _check_legacy_reads(app_client, url, old_graph)
    app_client.headers["X-Modeling-Canvas"] = "1.1"
    loaded = data_of(await app_client.get(url))
    chart = {
        "id": "obs",
        "kind": "missing_rate",
        "source_node": old_graph["nodes"][0]["id"],
        "source_port": "frame",
        "columns": [],
        "position": {"left": 30, "top": 50},
    }
    upgraded = {**old_graph, "format_version": "1.1", "observations": [chart]}
    first = await app_client.patch(
        url,
        json={
            "graph": upgraded,
            "expected_graph_revision": loaded["graph_revision"],
        },
    )
    assert first.status_code == HTTP_OK, first.text
    del app_client.headers["X-Modeling-Canvas"]
    old_save = await app_client.patch(url, json={"graph": old_graph})
    assert old_save.status_code == HTTP_CONFLICT
    assert (await app_client.get(url)).status_code == HTTP_CONFLICT
    app_client.headers["X-Modeling-Canvas"] = "1.1"
    stale = await app_client.patch(
        url,
        json={
            "graph": {**upgraded, "observations": []},
            "expected_graph_revision": loaded["graph_revision"],
        },
    )
    assert stale.status_code == HTTP_CONFLICT
    metadata = await app_client.patch(url, json={"name": "保留图表"})
    assert data_of(metadata)["graph"]["observations"] == [chart]
    removed = await app_client.patch(
        url,
        json={
            "graph": {**upgraded, "observations": []},
            "expected_graph_revision": data_of(first)["graph_revision"],
        },
    )
    assert data_of(removed)["graph"]["observations"] == []


async def _check_legacy_reads(
    app_client: httpx.AsyncClient, url: str, old_graph: dict[str, Any]
) -> None:
    """校验旧版读取与校验响应不包含观察图新字段。

    Args: app_client, url, old_graph。
    """
    legacy = data_of(await app_client.get(url))
    assert "graph_revision" not in legacy
    assert "computation_key" not in legacy
    assert "observations" not in legacy["graph"]
    legacy_check = data_of(
        await app_client.post(f"{url}:validate", json={"graph": old_graph})
    )
    assert set(legacy_check) == {"is_valid", "issues", "known_columns"}
