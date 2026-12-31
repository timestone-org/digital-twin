"""终态训练记录及未被引用的模型原子删除。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStore
from platform_server.apps.modeling.crud import (
    model_version_crud,
    pipeline_crud,
    run_crud,
)
from platform_server.apps.modeling.management_errors import RunNotDeletable
from platform_server.apps.modeling.protocols import ACTIVE_RUN_STATUSES
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.services import (
    artifact_cleanup,
    artifact_store,
    model_service,
)
from platform_server.apps.modeling.services.run_service import require_run


async def delete_run(
    session: AsyncSession,
    run_id: uuid.UUID,
    store: ObjectStore | None,
) -> CommandResourceOut:
    """删除终态训练记录及未被引用的关联模型。Args: session, run_id, store。"""
    run = await require_run(session, run_id)
    await pipeline_crud.lock(session, run.pipeline_id)
    await session.refresh(run, with_for_update=True)
    if run.status in ACTIVE_RUN_STATUSES or run.publication_status == "pending":
        raise RunNotDeletable("训练或模型发布仍在进行，请等待完成后删除")
    version = await model_version_crud.get_by_run(session, run_id)
    if version is not None:
        await model_service.retire_locked_pipeline_version(session, version)
    await run_crud.delete(session, run)
    await session.flush()
    artifact_cleanup.discard_after_commit(
        session, store, artifact_store.run_prefix(str(run_id))
    )
    if version is not None:
        artifact_cleanup.discard_after_commit(
            session, store, artifact_store.model_key(str(version.id))
        )
    return CommandResourceOut(id=run_id)
