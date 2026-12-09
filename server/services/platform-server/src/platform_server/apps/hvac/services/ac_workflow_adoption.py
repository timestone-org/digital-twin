"""从房间工作流的冻结版本建立预测配置。"""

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
    load_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import adopt_version


async def apply_versions(
    session: AsyncSession,
    model: AcModel,
    payload: AcModelCreateIn,
    timezone: str,
) -> None:
    versions = [
        v
        for v in (
            payload.shutdown_workflow_version_id,
            payload.startup_workflow_version_id,
        )
        if v is not None
    ]
    if not versions:
        return
    configuration = await load_configuration(
        session,
        model.room_id,
        timezone=timezone,
        rules=ExtractionRules(),
        should_lock_units=True,
    )
    for version in versions:
        binding = await adopt_version(
            session, model, version, configuration, model.created_by
        )
        expected = (
            "hvac_startup"
            if version == payload.startup_workflow_version_id
            else "hvac_shutdown_loss"
        )
        if binding.kind != expected:
            raise ModelConfigInvalid("工作流版本与所选用途不一致")


async def update_version(
    session: AsyncSession,
    model_id: uuid.UUID,
    version_id: uuid.UUID,
    timezone: str,
    actor: str,
) -> None:
    """保留预测配置、其他作用范围和点位，采用目标版本。"""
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
    await commit_before_receipt(session)
