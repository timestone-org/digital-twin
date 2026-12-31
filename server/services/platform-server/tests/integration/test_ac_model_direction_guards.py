"""模型用途约束试算、工作流和点位绑定。"""

import uuid

import httpx
import pytest
from conftest import AppContext
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    create_body,
    seed_room,
)
from platform_server.apps.hvac.catalog import AC_VIEW

pytestmark = pytest.mark.requires_postgres


@pytest.mark.parametrize(
    "case",
    [
        ("startup", "hvac_shutdown_loss", "shutdown_loss_node_id", "double"),
        ("shutdown", "hvac_startup", "recommendation_node_id", "string"),
    ],
)
async def test_unused_direction_rejects_trials_and_bindings(
    app_context: AppContext,
    sign: SignHeaders,
    ac_source: FakeAcSource,
    node_writer: FakeNodeWriter,
    case: tuple[str, str, str, str],
) -> None:
    """验证未启用用途方向时拒绝试算、点位与工作流绑定。

    Args: app_context, sign, ac_source, node_writer, case。
    """
    mode, kind, field, data_type = case
    room = await seed_room(app_context.session)
    client = app_context.client
    manager = sign(TRAIN_PERMISSIONS)
    created = await client.post(
        f"{PREFIX}/ac-models",
        headers=manager,
        json=create_body(room, prediction_mode=mode),
    )
    assert created.status_code == 202, created.text
    path = f"{PREFIX}/ac-models/{created.json()['data']['id']}"
    await _assert_trials_rejected(
        client, path, mode, list(room.serials), sign([AC_VIEW])
    )
    assert not ac_source.queries
    instance, node = uuid.uuid4(), uuid.uuid4()
    node_writer.add(instance, node, data_type=data_type)
    publication = await client.put(
        f"{path}/publication",
        headers=manager,
        json={"opcua_instance_id": str(instance), field: str(node)},
    )
    assert publication.status_code == 422, publication.text
    rejected = await client.put(
        f"{path}/workflow-bindings",
        headers=manager,
        json={
            "bindings": [{"kind": kind, "model_version_id": str(uuid.uuid4())}]
        },
    )
    assert rejected.status_code == 422, rejected.text
    assert "未启用" in rejected.json()["message"]


async def _assert_trials_rejected(
    client: httpx.AsyncClient,
    path: str,
    mode: str,
    serials: list[str],
    reader: dict[str, str],
) -> None:
    """断言未启用方向的试算与分析请求被拒绝。

    Args: client, path, mode, serials, reader。
    """
    running = {"running_set": serials}
    if mode == "startup":
        trial = await client.post(
            f"{path}:predict-shutdown-loss", headers=reader, json=running
        )
        other = await client.get(
            f"{path}/shutdown-analysis",
            headers=reader,
            params={"target_at": "2026-08-06T14:00:00Z"},
        )
    else:
        trial = await client.post(
            f"{path}:predict", headers=reader, json=running
        )
        other = await client.post(f"{path}:recommend", headers=reader, json={})
    assert (trial.status_code, other.status_code) == (
        422,
        404 if mode == "startup" else 422,
    )
    assert trial.json()["code"] == 41620
