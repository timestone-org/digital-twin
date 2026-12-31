"""提供模型实例的训练发起与版本部署操作。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.crud.template import instances
from platform_server.apps.modeling.errors import (
    InstanceNotFound,
    ModelVersionUnservable,
)
from platform_server.apps.modeling.schemas import (
    ModelDeploymentCreateIn,
    ModelDeploymentOut,
    RunOut,
    RunStartIn,
)
from platform_server.apps.modeling.schemas.template import (
    ModelingInstanceDeployIn,
)
from platform_server.apps.modeling.services import (
    deployment_service,
    run_service,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.publish_service import (
    require_version,
)
from platform_server.apps.modeling.services.run_service import RunContext
from platform_server.apps.modeling.services.template_service import record_audit


async def _require_instance_exists(
    session: AsyncSession, instance_id: uuid.UUID
) -> None:
    """校验模型实例存在，不存在时报错。Args: session, instance_id。"""
    if await instances.get(session, instance_id) is None:
        raise InstanceNotFound("模型实例不存在")


async def train_instance(
    session: AsyncSession,
    instance_id: uuid.UUID,
    payload: RunStartIn,
    context: RunContext,
) -> RunOut:
    """为指定模型实例发起训练运行。

    Args: session, instance_id, payload, context。
    """
    await _require_instance_exists(session, instance_id)
    return await run_service.start_run(
        session, pipeline_id=instance_id, payload=payload, context=context
    )


async def deploy_instance(
    session: AsyncSession,
    instance_id: uuid.UUID,
    payload: ModelingInstanceDeployIn,
    actor: Actor,
) -> ModelDeploymentOut:
    """部署指定模型实例下可上线的模型版本。

    Args: session, instance_id, payload, actor。
    """
    await _require_instance_exists(session, instance_id)
    version = await require_version(session, payload.model_version_id)
    if version.pipeline_id != instance_id or not version.servable:
        raise ModelVersionUnservable("请选择本模型实例下可部署的模型版本")
    result = await deployment_service.create_deployment(
        session,
        payload=ModelDeploymentCreateIn(**payload.model_dump()),
        actor=actor,
        loaded_version=version,
    )
    record_audit(
        session,
        actor,
        "instance_deployed",
        instance_id,
        (
            None,
            {
                "deployment_id": str(result.id),
                "model_version_id": str(version.id),
            },
        ),
    )
    return result
