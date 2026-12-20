"""两种空调模板从观测、时序留出到绑定版本与 HTTP 预测的闭环。"""

import json
import uuid
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from conftest import AppContext
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    TZ,
    Seeded,
    SignHeaders,
    create_model,
    seed_room,
)
from integration.hvac_workflow_helpers import (
    binding,
    seed_native_artifact,
    seed_training_episodes,
    train_graph,
)
from integration.modeling_helpers import data_of
from platform_server.apps.hvac.catalog import AC_VIEW
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.models import AcMetricLimit, AcUnit
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    ShutdownLossPredictOut,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.modeling.catalog import (
    MODELING_VIEW,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph

pytestmark = pytest.mark.requires_postgres
_FIXTURE = (  # 空调时长工作流图样例文件路径
    Path(__file__).resolve().parents[5]
    / "web/app/tests/pages/Modeling/fixtures/hvacDurationGraphs.json"
)


def _configured_graph(key: str, room: uuid.UUID) -> dict[str, object]:
    """按房间配置工作流图样例并返回字典。Args: key, room。"""
    graph = PipelineGraph.model_validate(json.loads(_FIXTURE.read_text())[key])
    source = graph.nodes[0]
    source.config["room_id"] = str(room)
    if key == "hvac_shutdown_loss":
        source.config.update(until="2026-08-07T00:00:00+08:00", lookback_days=6)
    return graph.model_dump(mode="json")


def _shutdown_rows() -> list[dict[str, object]]:
    """每四次全停有一次观测被复开截断，其余在第 5 分钟实测越界。"""
    rows: list[dict[str, object]] = []
    start = datetime.fromisoformat("2026-08-01T01:00:00")
    for cycle in range(20):
        is_censored = cycle % 4 == 2
        stop = start + timedelta(hours=cycle * 6)
        rows.extend(
            {
                "CT": stop + timedelta(minutes=minute),
                "fan_frequency": (
                    25 if minute == -1 or (is_censored and minute == 2) else 0
                ),
                "workshop_temp_avg": 40 if minute == 5 else 23,
                "workshop_humidity_avg": 55,
            }
            for minute in range(-1, 3 if is_censored else 6)
        )
    return rows


def _running_minutes(stop: datetime) -> list[dict[str, object]]:
    """停机前跨度五分钟的六个真实读数。Args: stop。"""
    return [
        {
            "CT": stop + timedelta(minutes=minute),
            "fan_frequency": 25,
            "workshop_temp_avg": 23 + (minute + 1) / 5,
            "workshop_humidity_avg": 55 - (minute + 1) / 5,
        }
        for minute in range(-6, 0)
    ]


def _trend_history() -> list[dict[str, object]]:
    """生成带部分缺失分钟段的停机趋势历史样本。"""
    rows: list[dict[str, object]] = []
    first = datetime.fromisoformat("2026-08-01T01:00:00")
    for cycle in range(20):
        stop = first + timedelta(hours=cycle * 6)
        readings = _running_minutes(stop)
        lost = 5
        if cycle % 4 == 3:
            del readings[2]
            lost = 15
        rows.extend(readings)
        rows.extend(
            {
                "CT": stop + timedelta(minutes=minute),
                "fan_frequency": 0,
                "workshop_humidity_avg": 55,
                "workshop_temp_avg": 40 if minute == lost else 23,
            }
            for minute in range(lost + 1)
        )
    return rows


def _assert_historical_sql(ac_source: FakeAcSource) -> None:
    """核对两个机组的 SQL 均使用所选历史区间。Args: ac_source。"""
    windows = [params for _, params in ac_source.queries if "anchor" in params]
    assert len(windows) == 2
    for params in windows:
        assert params["anchor"] == datetime.fromisoformat("2026-08-01T00:00:00")
        assert params["range_end"] == datetime.fromisoformat(
            "2026-08-07T00:00:00"
        )


async def test_loss_template_freezes_only_confirmed_first_crossings(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证失标模板仅冻结确认的首次失标事件并完成绑定预测。

    Args: app_context, ac_source, sign。
    """
    seeded = await seed_room(app_context.session)
    ac_source.samples = _shutdown_rows()
    version = await train_graph(
        app_context,
        _configured_graph("hvac_shutdown_loss", seeded.room_id),
        AcSourceReader(source=ac_source, timezone=TZ),
    )
    _assert_historical_sql(ac_source)
    client = app_context.client
    author = sign(TRAIN_PERMISSIONS)
    model = await create_model(
        client, author, seeded, prediction_mode="shutdown", serving_sets=[]
    )
    path = f"{PREFIX}/ac-models/{model['id']}"
    wrong = await client.put(
        f"{path}/workflow-bindings",
        headers=author,
        json={"bindings": [binding(None, version, kind="hvac_shutdown")]},
    )
    assert wrong.status_code == 422
    chosen = await client.put(
        f"{path}/workflow-bindings",
        headers=author,
        json={"bindings": [binding(None, version, kind="hvac_shutdown_loss")]},
    )
    assert chosen.status_code == 200, chosen.text
    result = await client.post(
        f"{path}:predict-shutdown-loss",
        headers=sign([AC_VIEW]),
        json={
            "running_set": seeded.serials,
            "at": "2026-08-07T03:00:00Z",
            "readings": {
                key: {"workshop_temp_avg": 23, "workshop_humidity_avg": 55}
                for key in seeded.serials
            },
        },
    )
    assert result.status_code == 200, result.text
    prediction = data_of(result)
    assert prediction["status"] == "predicted"
    assert prediction["predicted_loss_minutes"] == pytest.approx(5)
    assert prediction["predicted_loss_at"] == "2026-08-07T03:05:00.000Z"
    assert prediction["workflow_model_version_id"] == version


async def test_startup_template_trains_on_partial_readings_and_serves_room(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证开机模板可用局部读数训练并服务房间预测。Args: app_context, sign。"""
    client = app_context.client
    seeded = await seed_room(app_context.session)
    await seed_training_episodes(app_context.session, seeded)
    version = await train_graph(
        app_context, _configured_graph("hvac_startup", seeded.room_id)
    )
    author = sign(TRAIN_PERMISSIONS)
    model = await create_model(client, author, seeded)
    await seed_native_artifact(app_context.session, model["id"], seeded)
    path = f"{PREFIX}/ac-models/{model['id']}"
    chosen = await client.put(
        f"{path}/workflow-bindings",
        headers=author,
        json={"bindings": [binding(None, version)]},
    )
    assert chosen.status_code == 200, chosen.text
    for serials, expected in ((seeded.serials[:1], 37), (seeded.serials, 55)):
        response = await client.post(
            f"{path}:predict",
            headers=sign([AC_VIEW]),
            json={
                "running_set": serials,
                "at": "2026-02-01T00:00:00Z",
                "readings": {
                    key: {"workshop_temp_avg": 30} for key in seeded.serials
                },
            },
        )
        assert response.status_code == 200, response.text
        prediction = data_of(response)
        assert prediction["workflow_model_version_id"] == version
        assert prediction["p50"] == pytest.approx(expected, abs=1)


async def _bind_trend(
    app_context: AppContext,
    ac_source: FakeAcSource,
    sign: SignHeaders,
    seeded: Seeded,
) -> tuple[str, str]:
    """创建、训练并绑定使用趋势的工作流。

    Args: app_context, ac_source, sign, seeded。
    """
    graph = PipelineGraph.model_validate(
        _configured_graph("hvac_shutdown_loss", seeded.room_id)
    )
    graph.nodes[0].config["input_mode"] = "trend_5m"
    ac_source.samples = _trend_history()
    version = await train_graph(
        app_context,
        graph.model_dump(mode="json"),
        AcSourceReader(source=ac_source, timezone=TZ),
    )
    client = app_context.client
    author = sign(TRAIN_PERMISSIONS)
    model = await create_model(
        client, author, seeded, prediction_mode="shutdown", serving_sets=[]
    )
    path = f"{PREFIX}/ac-models/{model['id']}"
    chosen = await client.put(
        f"{path}/workflow-bindings",
        headers=author,
        json={"bindings": [binding(None, version, kind="hvac_shutdown_loss")]},
    )
    assert chosen.status_code == 200, chosen.text
    return f"{path}:predict-shutdown-loss", version


async def test_loss_trend_training_and_scoring_require_the_same_five_minutes(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证失标趋势模型在训练与预测阶段均要求完整五分钟窗口。

    Args: app_context, ac_source, sign。
    """
    seeded = await seed_room(app_context.session)
    route, version = await _bind_trend(app_context, ac_source, sign, seeded)
    client = app_context.client
    ac_source.samples = _running_minutes(
        datetime.fromisoformat("2026-08-07T11:00:00")
    )
    payload: dict[str, object] = {
        "running_set": seeded.serials,
        "at": "2026-08-07T03:00:00Z",
    }
    headers = sign([AC_VIEW])
    found = await _predict_loss(client, route, payload, headers)
    assert str(found.workflow_model_version_id) == version
    assert found.predicted_loss_minutes == pytest.approx(5)
    del ac_source.samples[2]
    missing = await _predict_loss(client, route, payload, headers)
    assert missing.workflow_model_version_id is None
    assert missing.predicted_loss_minutes is None
    assert missing.is_trend_unavailable
    ac_source.samples = _shutdown_rows()
    payload["readings"] = {
        key: {"workshop_temp_avg": 23, "workshop_humidity_avg": 55}
        for key in seeded.serials
    }
    manual = await _predict_loss(client, route, payload, headers)
    assert manual.is_trend_unavailable
    assert manual.workflow_model_version_id is None
    assert manual.sample_count == 0
    assert manual.predicted_loss_minutes is None


async def _predict_loss(
    client: httpx.AsyncClient,
    path: str,
    payload: dict[str, object],
    headers: dict[str, str],
) -> ShutdownLossPredictOut:
    """调用失标预测接口并校验响应结构。Args: client, path, payload, headers。"""
    response = await client.post(path, headers=headers, json=payload)
    assert response.status_code == 200, response.text
    return ShutdownLossPredictOut.model_validate(data_of(response))


async def test_shutdown_only_version_serves_exact_group_without_startup_batch(
    app_context: AppContext,
    ac_source: FakeAcSource,
    node_writer: FakeNodeWriter,
) -> None:
    """验证无开机批次时仅停机版本也可服务精确机组组合并发布。

    Args: app_context, ac_source, node_writer。
    """
    room = await seed_room(app_context.session, has_startup_batch=False)
    client = app_context.client
    assert (
        await ac_startup_batch_crud.find_current(
            app_context.session, room.room_id
        )
        is None
    )
    made = await client.post(
        f"{PREFIX}/ac-models",
        json={
            "room_id": str(room.room_id),
            "name": "关机预测",
            "training_pipeline_id": str(room.workflows["shutdown"]),
            "prediction_mode": "shutdown",
        },
    )
    assert made.status_code == 202, made.text
    model = data_of(made)
    assert model["status"] == "queued"
    assert model["trained_at"] is None
    path = f"{PREFIX}/ac-models/{model['id']}"
    version = await _bind_exact_loss(app_context, room, path, ac_source)
    trial = await client.post(
        f"{path}:predict-shutdown-loss",
        json={
            "running_set": list(room.serials),
            "at": "2026-08-07T03:00:00Z",
            "readings": {
                serial: {"workshop_temp_avg": 23, "workshop_humidity_avg": 55}
                for serial in room.serials
            },
        },
    )
    assert trial.status_code == 200, trial.text
    assert data_of(trial)["workflow_model_version_id"] == version
    assert data_of(trial)["predicted_loss_minutes"] == pytest.approx(5)
    now = datetime.now(ZoneInfo(TZ)).replace(
        tzinfo=None, second=0, microsecond=0
    )
    ac_source.samples = _running_minutes(now + timedelta(minutes=1))
    await _verify_loss_publication(client, path, node_writer)


async def _bind_exact_loss(
    app_context: AppContext, room: Seeded, path: str, ac_source: FakeAcSource
) -> str:
    """训练并绑定精确机组组合的停机失标版本。

    Args: app_context, room, path, ac_source。
    """
    graph = PipelineGraph.model_validate(
        _configured_graph("hvac_shutdown_loss", room.room_id)
    )
    graph.nodes[0].config["running_set"] = list(room.serials)
    ac_source.samples = _shutdown_rows()
    version = await train_graph(
        app_context,
        graph.model_dump(mode="json"),
        AcSourceReader(source=ac_source, timezone=TZ),
    )
    client = app_context.client
    candidates = await client.get(f"{path}/workflow-candidates")
    assert candidates.status_code == 200, candidates.text
    assert any(
        item["model_version_id"] == version
        and item["running_set"] == list(room.serials)
        for item in candidates.json()["data"]
    )
    saved = await client.put(
        f"{path}/workflow-bindings",
        json={
            "bindings": [
                {
                    "kind": "hvac_shutdown_loss",
                    "running_set": list(room.serials),
                    "model_version_id": version,
                }
            ]
        },
    )
    assert saved.status_code == 200, saved.text
    return version


async def test_binding_reports_changed_limits_and_rebound_version_is_used(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证阈值变更会标记绑定失效且重绑后使用新版本。

    Args: app_context, ac_source, sign。
    """
    room = await seed_room(app_context.session, has_startup_batch=False)
    client = app_context.client
    made = await client.post(
        f"{PREFIX}/ac-models",
        json={
            "room_id": str(room.room_id),
            "name": "关机预测",
            "training_pipeline_id": str(room.workflows["shutdown"]),
            "prediction_mode": "shutdown",
        },
    )
    path = f"{PREFIX}/ac-models/{data_of(made)['id']}"
    old_version = await _bind_exact_loss(app_context, room, path, ac_source)
    headers = sign([AC_VIEW, MODELING_VIEW])
    before = await client.get(f"{path}/workflow-bindings", headers=headers)
    (row,) = data_of(before)
    assert row["assessment"]["is_eligible"] is True
    assert row["assessment"]["pipeline_id"]

    await _change_temperature_limit(app_context.session, room.serials[0])
    changed = await client.get(f"{path}/workflow-bindings", headers=headers)
    (row,) = data_of(changed)
    assert row["model_version_id"] == old_version
    assert row["assessment"]["is_eligible"] is False
    assert "达标范围" in row["assessment"]["reason"]
    assert row["assessment"]["name"]
    restricted = await client.get(
        f"{path}/workflow-bindings", headers=sign([AC_VIEW])
    )
    assert data_of(restricted)[0]["assessment"]["name"] is None

    new_version = await _bind_exact_loss(app_context, room, path, ac_source)
    trial = await _predict_loss(
        client,
        f"{path}:predict-shutdown-loss",
        {
            "running_set": list(room.serials),
            "at": "2026-08-07T03:00:00Z",
            "readings": {
                serial: {"workshop_temp_avg": 23, "workshop_humidity_avg": 55}
                for serial in room.serials
            },
        },
        headers,
    )
    assert new_version != old_version
    assert str(trial.workflow_model_version_id) == new_version


async def _verify_loss_publication(
    client: httpx.AsyncClient, path: str, writer: FakeNodeWriter
) -> None:
    """按平台发布流程核对单个失标点位的写入结果。Args: client, path, writer。"""
    instance, node = uuid.uuid4(), uuid.uuid4()
    writer.add(instance, node, data_type="double")
    bound = await client.put(
        f"{path}/publication",
        json={
            "opcua_instance_id": str(instance),
            "shutdown_loss_node_id": str(node),
        },
    )
    assert bound.status_code == 200, bound.text
    pushed = await client.post(f"{path}/publication:publish")
    assert pushed.status_code == 200, pushed.text
    outcome = data_of(pushed)
    assert outcome["status"] == "ok"
    assert outcome["written_count"] == 1
    (item,) = outcome["items"]
    assert item["kind"] == "shutdown_loss"
    assert item["is_written"] is True
    assert item["value"] == pytest.approx(5)
    ((target, [written]),) = writer.writes
    assert target == instance
    assert written.id == node
    assert written.value == pytest.approx(5)


async def _change_temperature_limit(session: AsyncSession, serial: str) -> None:
    """修改指定机组的温度上限以触发配置变更。Args: session, serial。"""
    limit = await session.scalar(
        select(AcMetricLimit).join(AcUnit).where(AcUnit.serial == serial)
    )
    assert limit is not None
    limit.upper_limit = Decimal(27)
    await session.flush()
