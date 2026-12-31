"""验证模型创建、重训、换绑与试算对选定工作流版本的契约。"""

import uuid

import pytest
from conftest import AppContext
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    PREFIX,
    TZ,
    Seeded,
    SignHeaders,
    create_body,
    seed_room,
)
from integration.hvac_workflow_helpers import (
    seed_shutdown_episodes,
    seed_training_episodes,
    workflow_graph,
)
from integration.modeling_helpers import create_pipeline, data_of, drive_run
from integration.test_hvac_duration_templates import (
    _configured_graph,
    _shutdown_rows,
)
from integration.workflow_training_driver import train_selected_workflow
from lib.stream import RedisStream, StreamGroup
from platform_server.apps.hvac.models import AcModel, AcModelArtifact
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_model_worker import (
    TrainerOptions,
    TrainingConsumer,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph

pytestmark = pytest.mark.requires_postgres


async def _room_pipeline(context: AppContext) -> tuple[Seeded, str]:
    """初始化房间样本并创建对应的开机训练工作流。

    Args: context。
    """
    seeded = await seed_room(context.session)
    await seed_training_episodes(context.session, seeded)
    await context.session.commit()
    pipeline = await create_pipeline(
        context.client,
        "room-" + uuid.uuid4().hex[:12],
        workflow_graph(seeded.room_id, None, "hvac_startup"),
    )
    return seeded, str(pipeline["id"])


async def test_room_workflow_creation_and_retraining(
    app_context: AppContext, sign: SignHeaders, training_stream: RedisStream
) -> None:
    """验证创建与重训生成独立工作流运行并校验操作权限。

    Args: app_context, sign, training_stream。
    """
    context = app_context
    seeded, pipeline = await _room_pipeline(context)
    collection = f"{PREFIX}/ac-models"
    body = create_body(seeded, training_pipeline_id=pipeline)
    denied = await context.client.post(
        collection, json=body, headers=sign(["ac:manage"])
    )
    assert denied.status_code == 403
    response = await context.client.post(collection, json=body)
    assert response.status_code == 202, response.text
    model = data_of(response)
    assert model["training_pipeline_id"] == pipeline
    model_id = uuid.UUID(model["id"])
    path = f"{collection}/{model_id}"
    trainer = WorkflowTrainer(
        context.sessions,
        training_stream,
        StreamGroup(
            stream=f"test:workflow-runs:{uuid.uuid4().hex}",
            group="test",
            consumer="test",
        ),
    )
    runs: set[uuid.UUID] = set()
    for iteration in range(2):
        if iteration:
            retrained = await context.client.post(path + ":retrain")
            assert retrained.status_code == 202, retrained.text
        run_id = await train_selected_workflow(context, model_id, trainer)
        runs.add(run_id)
        detail = data_of(await context.client.get(path))
        assert await context.session.get(AcModelArtifact, model_id) is None
        assert detail["workflow_run_id"] == str(run_id)
        assert detail["status"] == "ready"
        run = data_of(
            await context.client.get(f"{PREFIX}/modeling-runs/{run_id}")
        )
        bindings = data_of(
            await context.client.get(path + "/workflow-bindings")
        )
        assert bindings[0]["model_version_id"] == run["published_version_id"]
        assert bindings[0]["assessment"]["is_eligible"]
    assert len(runs) == 2
    await _failed_retry(context, model_id, trainer)


async def _failed_retry(
    context: AppContext, model_id: uuid.UUID, trainer: WorkflowTrainer
) -> None:
    """验证重训失败时保留前一个可用工作流绑定。

    Args: context, model_id, trainer。
    """
    model_path = f"{PREFIX}/ac-models/{model_id}"
    before = data_of(
        await context.client.get(model_path + "/workflow-bindings")
    )
    model = data_of(await context.client.get(model_path))
    pipeline_path = (
        f"{PREFIX}/modeling-pipelines/{model['training_pipeline_id']}"
    )
    graph = data_of(await context.client.get(pipeline_path))["graph"]
    next(n for n in graph["nodes"] if n["operator"] == "hvac_startup_filter")[
        "config"
    ]["row_limit"] = 1
    changed = await context.client.patch(pipeline_path, json={"graph": graph})
    assert changed.status_code == 200
    response = await context.client.post(model_path + ":retrain")
    assert response.status_code == 202
    async with context.sessions.session() as session:
        row = await session.get(AcModel, model_id)
        assert row is not None
        message = TrainMessage(model_id, "", row.training_dispatch_id)
        run_id, _ = await trainer.start(session, message)
        assert run_id is not None
    await drive_run(
        context.sessions,
        run_id,
        context.object_store,
        hvac_reader=AcSourceReader(source=FakeAcSource(), timezone=TZ),
    )
    await _consume_failed(context, trainer, message)
    failed = data_of(await context.client.get(model_path))
    assert failed["status"] == "failed"
    assert failed["workflow_run_id"] == str(run_id)
    assert (
        data_of(await context.client.get(model_path + "/workflow-bindings"))
        == before
    )


async def _consume_failed(
    context: AppContext, trainer: WorkflowTrainer, message: TrainMessage
) -> None:
    """处理失败的训练消息并刷新模型状态。

    Args: context, trainer, message。
    """
    consumer = TrainingConsumer(
        database=context.sessions,
        stream=trainer.stream,
        options=TrainerOptions(trainer.target, 1, 100, 1000, 30, TZ),
        workflow_trainer=trainer,
    )
    await consumer._process(message)


async def test_same_room_keeps_each_workflows_own_evaluation(
    app_context: AppContext, training_stream: RedisStream
) -> None:
    """验证同房间下不同工作流各自保留独立的评估指标。

    Args: app_context, training_stream。
    """
    context = app_context
    seeded, temperature_pipeline = await _room_pipeline(context)
    group_pipeline = await _count_pipeline(context, seeded.room_id)
    trainer = WorkflowTrainer(
        context.sessions,
        training_stream,
        StreamGroup(
            stream=f"test:workflow-runs:{uuid.uuid4().hex}",
            group="test",
            consumer="test",
        ),
    )
    scores: list[float] = []
    for pipeline in [temperature_pipeline, group_pipeline]:
        response = await context.client.post(
            f"{PREFIX}/ac-models",
            json=create_body(
                seeded,
                name="方案" + pipeline[:16] + pipeline[-8:],
                training_pipeline_id=pipeline,
            ),
        )
        assert response.status_code == 202, response.text
        model_id = uuid.UUID(data_of(response)["id"])
        trained = await train_selected_workflow(context, model_id, trainer)
        detail = data_of(
            await context.client.get(f"{PREFIX}/ac-models/{model_id}")
        )
        assert detail["workflow_run_id"] == str(trained)
        run = data_of(
            await context.client.get(f"{PREFIX}/modeling-runs/{trained}")
        )
        version = data_of(
            await context.client.get(
                f"{PREFIX}/modeling-model-versions/{run['published_version_id']}"
            )
        )
        assert version["pipeline_id"] == pipeline
        scores.append(float(version["metrics"]["mae"]))
    assert scores[0] == pytest.approx(9.0)
    assert scores[1] == pytest.approx(0.0, abs=1e-6)


async def _count_pipeline(context: AppContext, room_id: uuid.UUID) -> str:
    """为指定房间创建仅含运行台数的对比训练工作流。

    Args: context, room_id。
    """
    graph = PipelineGraph.model_validate(
        workflow_graph(room_id, None, "hvac_startup")
    )
    columns = next(node for node in graph.nodes if node.id == "columns")
    columns.config["columns"] = ["running_count", "duration_minutes"]
    group_pipeline = await create_pipeline(
        context.client,
        "groups-" + uuid.uuid4().hex[:12],
        graph.model_dump(mode="json"),
    )
    return str(group_pipeline["id"])


async def test_loss_configuration_trains_and_serves_only_its_bound_workflow(
    app_context: AppContext,
    ac_source: FakeAcSource,
    training_stream: RedisStream,
) -> None:
    """验证关机损失模型仅使用已绑定的工作流版本提供预测。

    Args: app_context, ac_source, training_stream。
    """
    context = app_context
    seeded = await seed_room(context.session)
    await seed_shutdown_episodes(context.session, seeded, _shutdown_rows())
    await context.session.commit()
    flow = await create_pipeline(
        context.client,
        "loss-" + uuid.uuid4().hex[:8],
        _configured_graph("hvac_shutdown_loss", seeded.room_id),
    )
    response = await context.client.post(
        PREFIX + "/ac-models",
        json={
            "room_id": str(seeded.room_id),
            "prediction_mode": "shutdown",
            "name": "关机流程验证",
            "training_pipeline_id": flow["id"],
        },
    )
    assert response.status_code == 202, response.text
    mid = uuid.UUID(data_of(response)["id"])
    path = f"{PREFIX}/ac-models/{mid}"
    trainer = WorkflowTrainer(
        context.sessions,
        training_stream,
        StreamGroup(
            stream="test:loss:" + uuid.uuid4().hex,
            group="runs",
            consumer="worker",
        ),
    )
    run_id = await train_selected_workflow(
        context, mid, trainer, AcSourceReader(source=ac_source, timezone=TZ)
    )
    version = data_of(
        await context.client.get(f"{PREFIX}/modeling-runs/{run_id}")
    )["published_version_id"]
    await _assert_loss_version(context, path, seeded, version)


async def _assert_loss_version(
    context: AppContext, path: str, seeded: Seeded, version: object
) -> None:
    """断言关机损失试算在绑定存在与清空时的返回状态。

    Args: context, path, seeded, version。
    """
    trial = {
        "running_set": seeded.serials,
        "at": "2026-08-07T03:00:00Z",
        "readings": {
            k: {"workshop_temp_avg": 23, "workshop_humidity_avg": 55}
            for k in seeded.serials
        },
    }
    result = data_of(
        await context.client.post(path + ":predict-shutdown-loss", json=trial)
    )
    assert result["status"] == "predicted"
    assert result["workflow_model_version_id"] == version
    assert result["predicted_loss_minutes"] == pytest.approx(5)
    assert (
        await context.client.put(
            path + "/workflow-bindings", json={"bindings": []}
        )
    ).status_code == 200
    missing = data_of(
        await context.client.post(path + ":predict-shutdown-loss", json=trial)
    )
    assert missing["status"] == "workflow_unavailable"
    assert missing["predicted_loss_minutes"] is None


async def test_rebinding_keeps_model_id_and_rejects_foreign_room(
    app_context: AppContext,
    sign: SignHeaders,
    training_stream: RedisStream,
) -> None:
    """验证换绑工作流保留模型标识与当前绑定且拒绝跨房间及越权操作。

    Args: app_context, sign, training_stream。
    """
    context = app_context
    seeded, first = await _room_pipeline(context)
    model = data_of(
        await context.client.post(
            f"{PREFIX}/ac-models",
            json=create_body(seeded, training_pipeline_id=first),
        )
    )
    mid = uuid.UUID(model["id"])
    path = f"{PREFIX}/ac-models/{mid}"
    trainer = _rebind_trainer(context, training_stream)
    await train_selected_workflow(context, mid, trainer)
    current = data_of(await context.client.get(path + "/workflow-bindings"))
    _, foreign = await _room_pipeline(context)
    assert (
        await context.client.post(
            path + ":retrain", json={"training_pipeline_id": foreign}
        )
    ).status_code == 400
    second = str(seeded.workflows["startup"])
    denied = await context.client.post(
        path + ":retrain",
        headers=sign(["ac:manage"]),
        json={"training_pipeline_id": second},
    )
    assert denied.status_code == 403
    assert (
        data_of(await context.client.get(path))["training_pipeline_id"] == first
    )
    queued = data_of(
        await context.client.post(
            path + ":retrain", json={"training_pipeline_id": second}
        )
    )
    assert queued["id"] == str(mid)
    assert queued["training_pipeline_id"] == second
    assert (
        data_of(await context.client.get(path + "/workflow-bindings"))
        == current
    )


def _rebind_trainer(
    context: AppContext, training_stream: RedisStream
) -> WorkflowTrainer:
    """构造用于换绑场景测试的工作流训练器。

    Args: context, training_stream。
    """
    return WorkflowTrainer(
        context.sessions,
        training_stream,
        StreamGroup(
            stream="test:rebind:" + uuid.uuid4().hex,
            group="runs",
            consumer="worker",
        ),
    )


async def test_training_rejects_an_unserved_filtered_combination(
    app_context: AppContext,
) -> None:
    """验证服务组合与工作流筛选条件不匹配时创建模型被拒绝。

    Args: app_context。
    """
    room = await seed_room(app_context.session)
    await app_context.session.commit()
    pipeline = await create_pipeline(
        app_context.client,
        "scope-" + uuid.uuid4().hex[:12],
        workflow_graph(room.room_id, room.serials, "hvac_startup"),
    )
    graph = pipeline["graph"]
    assert any(n["operator"] == "hvac_startup_filter" for n in graph["nodes"])
    response = await app_context.client.post(
        f"{PREFIX}/ac-models",
        json=create_body(
            room,
            training_pipeline_id=pipeline["id"],
            serving_sets=[[room.serials[0]]],
        ),
    )
    assert response.status_code == 422, response.text
    assert "精确组合" in response.json()["message"]
