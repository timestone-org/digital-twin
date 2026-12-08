"""创建与重训各自产生独立工作流运行，成功版本供房间试算。"""

import uuid
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor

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
    seed_training_episodes,
    workflow_graph,
)
from integration.modeling_helpers import create_pipeline, data_of, drive_run
from integration.workflow_training_driver import train_selected_workflow
from lib.stream import RedisStream, StreamGroup
from platform_server.apps.hvac.models.ac_model import AcModel
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_model_worker import (
    TrainerOptions,
    TrainerPool,
    TrainingConsumer,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph

pytestmark = pytest.mark.requires_postgres


@pytest.fixture
async def training_stream(redis_url: str) -> AsyncIterator[RedisStream]:
    stream = RedisStream(url=redis_url, should_delete_on_ack=True)
    try:
        yield stream
    finally:
        await stream.close()


async def _room_pipeline(context: AppContext) -> tuple[Seeded, str]:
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
    """工作流样本不足时保留前一个可用的绑定。"""
    model_path = f"{PREFIX}/ac-models/{model_id}"
    before = data_of(
        await context.client.get(model_path + "/workflow-bindings")
    )
    model = data_of(await context.client.get(model_path))
    pipeline_path = (
        f"{PREFIX}/modeling-pipelines/{model['training_pipeline_id']}"
    )
    graph = data_of(await context.client.get(pipeline_path))["graph"]
    next(n for n in graph["nodes"] if n["id"] == "source")["config"][
        "row_limit"
    ] = 1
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
    pool = TrainerPool(lambda: ThreadPoolExecutor(max_workers=1))
    consumer = TrainingConsumer(
        database=context.sessions,
        stream=trainer.stream,
        pool=pool,
        options=TrainerOptions(trainer.target, 1, 100, 1000, 30, TZ),
        workflow_trainer=trainer,
    )
    try:
        await consumer._process(message)
    finally:
        pool.shutdown()


async def test_same_room_keeps_each_workflows_own_evaluation(
    app_context: AppContext, training_stream: RedisStream
) -> None:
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
