"""将已确认删除接入建模持久命令。"""

from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.schemas.deletion import (
    DeletionTarget,
    ModelingDeletionIn,
)
from platform_server.apps.modeling.services import deletion
from platform_server.apps.modeling.services.command_gate import (
    DurableModelingGate,
)


async def confirm(
    write: DurableModelingGate,
    target: DeletionTarget,
    payload: ModelingDeletionIn,
) -> None:
    """执行持久删除命令。Args: write, target, payload。"""
    operations = {
        "pipeline": "delete_pipeline",
        "run": "delete_run",
        "version": "retire_version",
    }
    context = deletion.DeletionContext(write.caller, write.operator.source_ip)
    await write.run_once(
        endpoint=f"modeling.{operations[target.kind]}.{target.id}",
        model=CommandResourceOut,
        action=lambda: deletion.execute(
            write.session, target, payload.confirmation_token, context
        ),
    )
