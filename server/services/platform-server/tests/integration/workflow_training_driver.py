"""驱动选定工作流的训练与运行完成流程。"""

import uuid

from conftest import AppContext

from integration.ac_model_helpers import (
    TZ,
)
from integration.hvac_workflow_helpers import startup_training_reader
from integration.modeling_helpers import drive_run
from platform_server.apps.hvac.models.ac_model import AcModel
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)


async def train_selected_workflow(
    context: AppContext,
    model_id: uuid.UUID,
    trainer: WorkflowTrainer,
    reader: AcSourceReader | None = None,
) -> uuid.UUID:
    """投递并驱动指定空调模型的工作流训练直至完成。

    Args: context, model_id, trainer, reader。
    """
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
        hvac_reader=reader or startup_training_reader(),
    )
    await trainer.stream.ack(trainer.target, deliveries[0].entry_id)
    await trainer.train(msg, TZ)
    return run_id
