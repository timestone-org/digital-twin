"""从工作台模板创建、训练、采用房间工件并以工作流版本试算。"""

import uuid

import pytest
from conftest import AppContext

from integration.ac_model_helpers import PREFIX, SignHeaders, seed_room
from integration.hvac_workflow_helpers import (
    seed_training_episodes,
    train_graph,
)
from integration.modeling_helpers import data_of
from integration.test_hvac_duration_templates import _configured_graph
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW


@pytest.mark.requires_postgres
async def test_adopt_default_without_training_twice(
    app_context: AppContext, sign: SignHeaders
) -> None:
    context = app_context
    room = await seed_room(context.session)
    await seed_training_episodes(context.session, room)
    graph = _configured_graph("hvac_startup_default", room.room_id)
    version = await train_graph(context, graph)
    request = {
        "room_id": str(room.room_id),
        "name": "默认开机",
        "prediction_mode": "startup",
        "serving_sets": [list(room.serials), [room.serials[0]]],
        "startup_workflow_version_id": version,
    }
    path = f"{PREFIX}/ac-models"
    denied = await context.client.post(
        path, headers=sign([AC_VIEW, AC_MANAGE]), json=request
    )
    assert denied.status_code == 403
    bad = await context.client.post(path, json={**request, "half_life_days": 7})
    assert bad.status_code == 422, bad.text
    missing = await context.client.post(
        path,
        json={
            **request,
            "prediction_mode": "both",
            "shutdown_workflow_version_id": str(uuid.uuid4()),
        },
    )
    assert missing.status_code == 422, missing.text
    result = await context.client.post(path, json=request)
    assert result.status_code == 201, result.text
    model = data_of(result)
    assert model["status"] == "ready"
    assert model["sample_count"] == 80
    assert model["metrics"]["overall"]["count"] == 66
    assert model["metrics"]["overall"]["rmse"] == pytest.approx(0, abs=1e-8)
    bindings = data_of(
        await context.client.get(f"{path}/{model['id']}/workflow-bindings")
    )
    assert [item["model_version_id"] for item in bindings] == [version]
    await _assert_recommendations(
        context, f"{path}/{model['id']}", room.serials, version
    )


async def _assert_recommendations(
    context: AppContext, path: str, serials: tuple[str, str], version: str
) -> None:
    response = await context.client.post(
        f"{path}:recommend",
        json={
            "at": "2026-08-09T08:00:00Z",
            "readings": {s: {"workshop_temp_avg": 30} for s in serials},
        },
    )
    assert response.status_code == 200, response.text
    entries = data_of(response)["items"]
    assert [row["p50"] for row in entries] == pytest.approx([37, 55])
    assert all(row["workflow_model_version_id"] == version for row in entries)
    assert entries[0]["is_recommended"]
