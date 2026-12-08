"""创建与重训各自产生独立工作流运行，成功版本供房间试算。"""

import uuid
from concurrent.futures import ThreadPoolExecutor

from conftest import AppContext
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    TZ,
)
from integration.modeling_helpers import drive_run
from platform_server.apps.hvac.models.ac_model import AcModel
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_model_trainer import run_training
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)


async def train_selected_workflow(
    context: AppContext, model_id: uuid.UUID, trainer: WorkflowTrainer
) -> uuid.UUID:
    await trainer.stream.ensure_group(trainer.target)
    async with context.sessions.session() as session:
        model = await session.get(AcModel, model_id)
        assert model is not None
        assert model.training_dispatch_id is not None
        msg = TrainMessage(model_id, "", model.training_dispatch_id)
        run_id, _ = await trainer.start(session, msg)
        assert run_id is not None
        assert (await trainer.start(session, msg))[0] == run_id
    deliveries = await trainer.stream.read_group(
        trainer.target, count=2, block_ms=100
    )
    assert len(deliveries) == 1
    assert deliveries[0].fields["run_id"] == str(run_id)
    await drive_run(
        context.sessions,
        run_id,
        context.object_store,
        hvac_reader=AcSourceReader(source=FakeAcSource(), timezone=TZ),
    )
    await trainer.stream.ack(trainer.target, deliveries[0].entry_id)
    batch = await trainer.prepare(msg)
    with ThreadPoolExecutor(max_workers=1) as pool:
        outcome = await run_training(
            context.sessions,
            executor=pool,
            timezone=TZ,
            model_id=model_id,
            precomputed_batch_id=batch,
        )
    assert outcome.outcome == "trained", outcome
    return run_id
