"""提供模型写入口共用的未归档状态校验。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.crud import (
    management_state,
    model_version_crud,
)
from platform_server.apps.modeling.errors import ModelVersionNotFound
from platform_server.apps.modeling.management_errors import ModelingArchived
from platform_server.apps.modeling.models import ModelingInstance, ModelVersion


async def require_active_instance(
    session: AsyncSession, identity: uuid.UUID
) -> ModelingInstance | None:
    """校验指定模型实例未处于归档状态并返回实例记录。

    Args: session, identity。
    """
    instance = await management_state.lock_instance(session, identity)
    if instance is not None and instance.archived_at is not None:
        raise ModelingArchived("模型实例已归档，请先恢复")
    return instance


async def require_active_version(
    session: AsyncSession,
    identity: uuid.UUID,
    *,
    loaded: ModelVersion | None = None,
) -> ModelVersion:
    """校验指定模型版本及其所属实例均存在且未归档。

    Args: session, identity, loaded。
    """
    version = (
        loaded
        if loaded is not None
        else await model_version_crud.get(session, identity)
    )
    if version is None:
        raise ModelVersionNotFound("模型版本不存在")
    await require_active_instance(session, version.pipeline_id)
    locked = await management_state.lock_version(
        session, identity, loaded=version
    )
    if locked is None:
        raise ModelVersionNotFound("模型版本不存在")
    if locked.archived_at is not None:
        raise ModelingArchived("模型版本已归档，请先恢复")
    return locked
