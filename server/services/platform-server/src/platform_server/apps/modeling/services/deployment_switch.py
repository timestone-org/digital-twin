"""受修订、归属及签名保护的部署版本切换。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import CursorPage
from platform_server.apps.modeling.crud import (
    deployment_crud,
    model_version_crud,
)
from platform_server.apps.modeling.crud import deployment_switch as switches
from platform_server.apps.modeling.errors import (
    DeploymentNotFound,
    ModelVersionNotFound,
)
from platform_server.apps.modeling.management_errors import (
    DeploymentSwitchNotFound,
)
from platform_server.apps.modeling.models import ModelVersion
from platform_server.apps.modeling.schemas.deployment import ModelDeploymentOut
from platform_server.apps.modeling.schemas.management import (
    DeploymentRollbackIn,
    DeploymentSwitchIn,
    DeploymentSwitchOut,
    ManagementListQuery,
)
from platform_server.apps.modeling.services import deployment_service
from platform_server.apps.modeling.services.deployment_version_change import (
    change_version,
)
from platform_server.apps.modeling.services.management_cursor import (
    cursor_page,
    read_cursor,
)
from platform_server.apps.modeling.services.pipeline_service import Actor


async def switch_deployment(
    session: AsyncSession,
    identity: uuid.UUID,
    payload: DeploymentSwitchIn,
    actor: Actor,
) -> ModelDeploymentOut:
    """将部署切换至目标模型版本并返回最新部署信息。

    Args: session, identity, payload, actor。
    """
    deployment, source = await deployment_service.lock_deployment(
        session, identity
    )
    active = await change_version(
        session, deployment, payload, actor, source=source
    )
    await session.flush()
    return await deployment_service.present_loaded(session, deployment, active)


async def switch_deployment_locked(
    session: AsyncSession,
    identity: uuid.UUID,
    payload: DeploymentSwitchIn,
    actor: Actor,
    *,
    target: ModelVersion | None = None,
) -> ModelDeploymentOut:
    """在已锁定工作流的事务中锁定部署并切换至目标模型版本。

    Args: session, identity, payload, actor, target。
    """
    deployment = await deployment_crud.get_for_update(session, identity)
    if deployment is None:
        raise DeploymentNotFound("部署不存在")
    source = (
        target
        if target is not None and deployment.effective_version_id == target.id
        else await model_version_crud.get_for_deployment(session, deployment)
    )
    if source is None:
        raise ModelVersionNotFound("当前模型版本不存在")
    active = await change_version(
        session,
        deployment,
        payload,
        actor,
        source=source,
        target=target,
    )
    await session.flush()
    return await deployment_service.present_loaded(session, deployment, active)


async def rollback_deployment(
    session: AsyncSession,
    identity: uuid.UUID,
    payload: DeploymentRollbackIn,
    actor: Actor,
) -> ModelDeploymentOut:
    """将部署回滚至指定切换记录的来源版本。

    Args: session, identity, payload, actor。
    """
    deployment, source = await deployment_service.lock_deployment(
        session, identity
    )
    previous = await switches.get_switch(session, payload.switch_id)
    if previous is None or previous.deployment_id != identity:
        raise DeploymentSwitchNotFound("部署切换记录不存在")
    target = previous.from_model_id or previous.from_rule_id
    if target is None:
        raise DeploymentSwitchNotFound("切换记录没有可回滚版本")
    command = DeploymentSwitchIn(
        expected_revision=payload.expected_revision,
        model_version_id=target,
        is_signature_change_confirmed=payload.is_signature_change_confirmed,
    )
    active = await change_version(
        session, deployment, command, actor, previous.id, source=source
    )
    await session.flush()
    return await deployment_service.present_loaded(session, deployment, active)


async def list_switches(
    session: AsyncSession, identity: uuid.UUID, query: ManagementListQuery
) -> CursorPage[DeploymentSwitchOut]:
    """按游标分页查询部署的版本切换历史。

    Args: session, identity, query。
    """
    await deployment_service.require_deployment(session, identity)
    resource = f"deployment-switches:{identity}"
    rows = await switches.list_switches(
        session, identity, query.limit, read_cursor(query, resource)
    )
    items = [
        DeploymentSwitchOut(
            id=row.id,
            deployment_id=row.deployment_id,
            deployment_code=row.deployment_code,
            from_model_version_id=row.from_version_id,
            to_model_version_id=row.to_version_id,
            revision=row.revision,
            rollback_of_id=row.rollback_of_id,
            is_signature_change_confirmed=row.is_signature_change_confirmed,
            created_by_name=row.created_by_name,
            created_at=row.created_at,
        )
        for row in rows
    ]
    return cursor_page(items, query, resource)
