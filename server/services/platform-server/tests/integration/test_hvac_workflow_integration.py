"""以训练、固定版本绑定、试算和点位发布验证空调工作流。"""

import uuid
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest
from conftest import AppContext
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    Seeded,
    SignHeaders,
    create_model,
    seed_room,
)
from integration.hvac_workflow_helpers import (
    COMBINATION_P50,
    ROOM_P50,
    SINGLE_P50,
    binding,
    calibrated_room,
    seed_native_artifact,
    seed_training_episodes,
    train_graph,
    train_version,
    workflow_graph,
)
from integration.modeling_helpers import (
    PIPELINES,
    create_pipeline,
    data_of,
)
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.models import (
    AcModel,
)
from platform_server.apps.modeling.catalog import (
    MODELING_PUBLISH,
    MODELING_RUN,
    MODELING_VIEW,
)

pytestmark = pytest.mark.requires_postgres


async def _published_values(
    client: httpx.AsyncClient,
    path: str,
    keys: tuple[str, str],
    author: dict[str, str],
    node_writer: FakeNodeWriter,
) -> tuple[object, object, object]:
    """配置三个 OPC UA 点位并读取一次发布写入的值。

    Args: client, path, keys, author, node_writer。
    """
    instance, recommendation, single, combination = (
        uuid.uuid4() for _ in range(4)
    )
    node_writer.add(instance, recommendation, data_type="string")
    node_writer.add(instance, single, data_type="double")
    node_writer.add(instance, combination, data_type="double")
    points = await client.put(
        f"{path}/publication",
        headers=author,
        json={
            "opcua_instance_id": str(instance),
            "recommendation_node_id": str(recommendation),
            "set_bindings": [
                {"set_key": key, "node_id": str(identity)}
                for key, identity in zip(
                    keys, (single, combination), strict=True
                )
            ],
            "is_enabled": True,
        },
    )
    assert points.status_code == 200, points.text
    published = await client.post(f"{path}/publication:publish", headers=author)
    assert published.status_code == 200, published.text
    assert data_of(published)["status"] == "ok"
    written = {call.id: call.value for call in node_writer.writes[-1][1]}
    return written[recommendation], written[single], written[combination]


def _use_warm_readings(ac_source: FakeAcSource) -> None:
    """给下发链路提供相同的超限房间读数。Args: ac_source。"""
    ac_source.samples = [
        {
            "CT": (
                datetime.now(ZoneInfo("Asia/Shanghai")) - timedelta(seconds=20)
            ).replace(tzinfo=None),
            "workshop_temp_avg": 30.0,
            "fan_frequency": 42.0,
        }
    ]


async def test_workflow_predictions_reach_trials_and_opcua(
    app_context: AppContext,
    sign: SignHeaders,
    ac_source: FakeAcSource,
    node_writer: FakeNodeWriter,
) -> None:
    """单机版本优先于房间版本，试算保留区间，发布只发时长。

    Args: app_context, sign, ac_source, node_writer。
    """
    client = app_context.client
    author = sign(TRAIN_PERMISSIONS)
    seeded, model_id, startup, pooled = await calibrated_room(
        app_context, author
    )
    first = seeded.serials[0]
    path = f"{PREFIX}/ac-models/{model_id}"
    applied = await client.put(
        f"{path}/workflow-bindings",
        headers=author,
        json={"bindings": [binding(first, startup), binding(None, pooled)]},
    )
    assert applied.status_code == 200, applied.text
    readings = {
        serial: {"workshop_temp_avg": 30.0} for serial in seeded.serials
    }
    response = await client.post(
        f"{path}:predict",
        headers=sign([AC_VIEW]),
        json={"running_set": [first], "readings": readings},
    )
    assert response.status_code == 200, response.text
    prediction = data_of(response)
    assert prediction["workflow_model_version_id"] == startup
    assert prediction["p50"] == pytest.approx(SINGLE_P50)
    assert prediction["p10"] is None
    assert prediction["p90"] is None
    _use_warm_readings(ac_source)
    keys = first, "+".join(sorted(seeded.serials))
    recommendation, single, combination = await _published_values(
        client, path, keys, author, node_writer
    )
    assert recommendation == first
    assert single == pytest.approx(SINGLE_P50)
    assert combination == pytest.approx(ROOM_P50)


async def test_exact_combination_version_is_selected_and_published(
    app_context: AppContext,
    sign: SignHeaders,
    ac_source: FakeAcSource,
    node_writer: FakeNodeWriter,
) -> None:
    """精确组合与房间及单机绑定共存，按各自时长下发。

    Args: app_context, sign, ac_source, node_writer。
    """
    client = app_context.client
    author = sign(TRAIN_PERMISSIONS)
    seeded, model_id, startup, pooled = await calibrated_room(
        app_context, author
    )
    first = seeded.serials[0]
    group = sorted(seeded.serials)
    exact = await train_version(app_context, seeded, group[::-1])
    path = f"{PREFIX}/ac-models/{model_id}"
    exact_binding = {**binding(None, exact), "running_set": group[::-1]}
    rejected = await client.put(
        f"{path}/workflow-bindings",
        headers=author,
        json={"bindings": [{**exact_binding, "model_version_id": pooled}]},
    )
    assert rejected.status_code == 422, rejected.text
    applied = await client.put(
        f"{path}/workflow-bindings",
        headers=author,
        json={
            "bindings": [
                binding(first, startup),
                binding(None, pooled),
                exact_binding,
            ]
        },
    )
    assert applied.status_code == 200, applied.text
    scopes = {
        row["model_version_id"]: row["running_set"] for row in data_of(applied)
    }
    assert scopes == {startup: None, pooled: None, exact: group}
    _use_warm_readings(ac_source)
    recommendation, single, combination = await _published_values(
        client, path, (first, "+".join(group)), author, node_writer
    )
    assert recommendation == first
    assert single == pytest.approx(SINGLE_P50)
    assert combination == pytest.approx(COMBINATION_P50)


async def _legacy_pair(
    context: AppContext, author: dict[str, str]
) -> tuple[Seeded, AcModel, uuid.UUID]:
    """创建不含新快照的旧批次与模型配对夹具。Args: context, author。"""
    seeded = await seed_room(context.session)
    await seed_training_episodes(context.session, seeded)
    row = await create_model(
        context.client, author, seeded, serving_sets=[list(seeded.serials)]
    )
    model_id = str(row["id"])
    await seed_native_artifact(context.session, model_id, seeded)
    model = await context.session.get(AcModel, uuid.UUID(model_id))
    batch = await ac_startup_batch_crud.find_current(
        context.session, seeded.room_id
    )
    assert model is not None
    assert batch is not None
    batch.configuration_snapshot = None
    batch.params_fingerprint = "legacy-rules-only"
    batch.logic_version = 1
    await context.session.flush()
    return seeded, model, batch.id


async def test_precomputed_workflow_does_not_require_a_native_artifact(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证已计算批次不依赖旧快照且拒绝未配对内置工件。

    Args: app_context, sign。
    """
    client = app_context.client
    author = sign(TRAIN_PERMISSIONS)
    seeded, model, batch_id = await _legacy_pair(app_context, author)
    running = sorted(seeded.serials)
    graph = workflow_graph(
        seeded.room_id, running, "hvac_startup", precomputed_batch=batch_id
    )
    version = await train_graph(app_context, graph)
    path = f"{PREFIX}/ac-models/{model.id}"
    body = {"bindings": [{**binding(None, version), "running_set": running}]}
    refused = await client.put(
        f"{path}/workflow-bindings", headers=author, json=body
    )
    assert refused.status_code == 200, refused.text
    model.precomputed_batch_id = batch_id
    model.batch_fingerprint = "legacy-rules-only"
    model.batch_logic_version = 1
    await app_context.session.flush()
    accepted = await client.put(
        f"{path}/workflow-bindings", headers=author, json=body
    )
    assert accepted.status_code == 200, accepted.text
    prediction = await client.post(
        f"{path}:predict",
        headers=sign([AC_VIEW]),
        json={
            "running_set": running,
            "readings": {
                serial: {"workshop_temp_avg": 30.0} for serial in running
            },
        },
    )
    assert prediction.status_code == 200, prediction.text
    assert data_of(prediction)["workflow_model_version_id"] == version
    assert data_of(prediction)["p50"] == pytest.approx(COMBINATION_P50)


@pytest.mark.parametrize("permission", [AC_MANAGE, MODELING_PUBLISH])
async def test_binding_requires_both_management_permissions(
    app_context: AppContext, sign: SignHeaders, permission: str
) -> None:
    """验证仅持单一管理或发布权限无法修改绑定。

    Args: app_context, sign, permission。
    """
    seeded = await seed_room(app_context.session)
    client = app_context.client
    model = await create_model(
        client,
        sign(TRAIN_PERMISSIONS),
        seeded,
    )
    path = f"{PREFIX}/ac-models/{model['id']}/workflow-bindings"

    refused = await client.put(
        path, headers=sign([permission]), json={"bindings": []}
    )

    assert refused.status_code == 403, refused.text


async def test_binding_rejects_a_version_from_another_room(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证绑定拒绝其他房间训练的工作流版本。Args: app_context, sign。"""
    seeded = await seed_room(app_context.session)
    await seed_training_episodes(app_context.session, seeded)
    candidate = await train_version(app_context, seeded, None)
    other = await seed_room(app_context.session)
    client = app_context.client
    author = sign(TRAIN_PERMISSIONS)
    model = await create_model(client, author, other)

    refused = await client.put(
        f"{PREFIX}/ac-models/{model['id']}/workflow-bindings",
        headers=author,
        json={"bindings": [binding(None, candidate)]},
    )

    assert refused.status_code == 422, refused.text
    assert "房间" in refused.json()["message"]


def _shutdown_rows(hold_minutes: int) -> list[dict[str, object]]:
    """返回五次已观察停机及最新运行读数。Args: hold_minutes。"""
    rows: list[dict[str, object]] = []
    for day in range(1, 6):
        start = datetime.fromisoformat(f"2026-08-{day:02d}T14:00:00")
        rows.extend(
            {
                "CT": start + timedelta(minutes=minute),
                "fan_frequency": 25 if minute < 0 else 0,
                "workshop_temp_avg": 23 if minute <= hold_minutes else 40,
                "workshop_humidity_avg": 55,
            }
            for minute in range(-1, hold_minutes + 2)
        )
    rows.append(
        {
            "CT": datetime.fromisoformat("2026-08-06T13:50:00"),
            "fan_frequency": 25,
            "workshop_temp_avg": 23,
            "workshop_humidity_avg": 55,
        }
    )
    return rows


async def test_workflow_prediction_is_independent_of_historical_interval(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证工作流预测不受现有历史区间限制。Args: app_context, sign。"""
    client, session = app_context.client, app_context.session
    author = sign(TRAIN_PERMISSIONS)
    seeded = await seed_room(session)
    await seed_training_episodes(session, seeded)
    first = seeded.serials[0]
    model = await create_model(client, author, seeded, serving_sets=[[first]])
    await seed_native_artifact(
        session, str(model["id"]), seeded, upper_minutes=35.0
    )
    candidate = await train_version(app_context, seeded, first)
    path = f"{PREFIX}/ac-models/{model['id']}"
    applied = await client.put(
        f"{path}/workflow-bindings",
        headers=author,
        json={"bindings": [binding(first, candidate)]},
    )
    assert applied.status_code == 200, applied.text

    trial = await client.post(
        f"{path}:predict",
        headers=sign([AC_VIEW]),
        json={
            "running_set": [first],
            "readings": {
                serial: {"workshop_temp_avg": 30.0} for serial in seeded.serials
            },
        },
    )

    assert trial.status_code == 200, trial.text
    found = data_of(trial)
    assert found["p50"] == pytest.approx(SINGLE_P50)
    assert found["workflow_model_version_id"] == candidate


async def test_bound_workflow_version_cannot_be_retired_or_archived(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证已绑定工作流版本禁止退场、删除或归档。Args: app_context, sign。"""
    client = app_context.client
    seeded = await seed_room(app_context.session)
    await seed_training_episodes(app_context.session, seeded)
    version = await train_version(app_context, seeded, None)
    author = sign(TRAIN_PERMISSIONS)
    model = await create_model(client, author, seeded)
    path = f"{PREFIX}/ac-models/{model['id']}/workflow-bindings"
    applied = await client.put(
        path, headers=author, json={"bindings": [binding(None, version)]}
    )
    assert applied.status_code == 200, applied.text

    target = f"{PREFIX}/modeling-model-versions/{version}"
    impact = await client.get(f"{target}/deletion-impact")
    assert impact.status_code == 200, impact.text
    blocking = data_of(impact)
    assert "空调预测" in blocking["blocked_reason"]
    confirmed = await client.post(
        f"{target}:delete",
        json={"confirmation_token": blocking["confirmation_token"]},
    )
    assert confirmed.status_code == 409, confirmed.text
    retired = await client.delete(target)
    assert retired.status_code == 409, retired.text
    archived = await client.post(f"{target}:archive", json={})
    assert archived.status_code == 409, archived.text


async def test_workflow_training_requires_hvac_data_permission(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证运行空调工作流训练仍需具备空调查看权限。Args: app_context, sign。"""
    client = app_context.client
    seeded = await seed_room(app_context.session)
    pipeline = await create_pipeline(
        client,
        f"hvac-access-{uuid.uuid4().hex[:8]}",
        workflow_graph(seeded.room_id, None, "hvac_startup"),
    )

    refused = await client.post(
        f"{PIPELINES}/{pipeline['id']}:run",
        json={"trigger": "manual"},
        headers=sign([MODELING_RUN, MODELING_VIEW]),
    )

    assert refused.status_code == 403, refused.text
    assert "空调查看权限" in refused.json()["message"]
