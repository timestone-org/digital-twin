"""为模型应用或切换工作流冻结版本的服务。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import commit_before_receipt
from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.errors import (
    ModelConfigInvalid,
    ModelNotFound,
    ModelTrainingInProgress,
)
from platform_server.apps.hvac.models import AcModel
from platform_server.apps.hvac.schemas import AcModelCreateIn
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    sync_all_room_model_histories,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import adopt_version


async def apply_versions(
    session: AsyncSession,
    model: AcModel,
    payload: AcModelCreateIn,
    timezone: str,
) -> RoomConfiguration | None:
    """按创建入参为模型应用初始工作流版本并返回已加载房间配置。

    Args: session, model, payload, timezone。
    """
    pairs = [
        (version, expected)
        for version, expected in (
            (payload.shutdown_workflow_version_id, "hvac_shutdown_loss"),
            (payload.startup_workflow_version_id, "hvac_startup"),
        )
        if version is not None
    ]
    if not pairs:
        return None
    configuration = await load_configuration(
        session,
        model.room_id,
        timezone=timezone,
        rules=ExtractionRules(),
        should_lock_units=True,
    )
    for version, expected in pairs:
        binding = await adopt_version(
            session, model, version, configuration, model.created_by
        )
        if binding.kind != expected:
            raise ModelConfigInvalid("工作流版本与所选用途不一致")
    await session.flush()
    await sync_all_room_model_histories(
        session,
        model.room_id,
        actor=model.created_by,
        timezone=timezone,
        configuration=configuration,
    )
    return configuration


async def update_version(
    session: AsyncSession,
    model_id: uuid.UUID,
    version_id: uuid.UUID,
    timezone: str,
    actor: str,
    *,
    should_commit: bool = True,
) -> RoomConfiguration:
    """为既有模型切换至目标工作流版本并保留其余配置。

    Args: session, model_id, version_id, timezone, actor, should_commit。
    """
    model = await ac_model_crud.lock(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    if model.status in {"queued", "training"}:
        raise ModelTrainingInProgress("训练期间无法切换版本")
    configuration = await load_configuration(
        session,
        model.room_id,
        timezone=timezone,
        rules=ExtractionRules(),
        should_lock_units=True,
    )
    await adopt_version(session, model, version_id, configuration, actor)
    await session.flush()
    await sync_all_room_model_histories(
        session,
        model.room_id,
        actor=actor,
        timezone=timezone,
        configuration=configuration,
    )
    if should_commit:
        await commit_before_receipt(session)
    return configuration
