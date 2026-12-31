"""部署管理、历史密钥清理与调用统计。"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import NoReturn, cast

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.crud import (
    api_key_crud,
    call_log_crud,
    deployment_crud,
    model_version_crud,
    pipeline_crud,
)
from platform_server.apps.modeling.crud import deletion as deletion_crud
from platform_server.apps.modeling.crud import management_queries as query_crud
from platform_server.apps.modeling.errors import (
    ApiKeyNotFound,
    DeploymentCodeTaken,
    DeploymentKeysRetired,
    DeploymentNotFound,
    ModelVersionNotFound,
    ModelVersionUnservable,
)
from platform_server.apps.modeling.management_errors import (
    DeploymentRevisionConflict,
    WorkflowDeploymentConflict,
)
from platform_server.apps.modeling.models import (
    ModelingApiKey,
    ModelingDeployment,
    ModelVersion,
)
from platform_server.apps.modeling.protocols import ModelTask
from platform_server.apps.modeling.schemas import (
    ModelApiKeyOut,
    ModelCallStatOut,
    ModelDeploymentCreateIn,
    ModelDeploymentOut,
    ModelDeploymentUpdateIn,
)
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.schemas.management import DeploymentSwitchIn
from platform_server.apps.modeling.services.constraints import violates
from platform_server.apps.modeling.services.deployment_version_change import (
    change_version,
    require_deployment_version,
    require_revision,
)
from platform_server.apps.modeling.services.management_guard import (
    require_active_version,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.serving_contract import (
    invoke_url,
    signature_url,
)
from platform_server.apps.modeling.services.template_service import record_audit

STATS_WINDOW_DAYS = 30  # 调用统计默认回看天数
# 部署对外标识唯一约束名
DEPLOYMENT_CODE_CONSTRAINT = "uq_modeling_deployments_code"


@dataclass(frozen=True)
class _Presented:
    """封装部署记录及其关联版本与密钥数量。"""

    row: ModelingDeployment
    version: ModelVersion
    key_count: int


async def create_deployment(
    session: AsyncSession,
    *,
    payload: ModelDeploymentCreateIn,
    actor: Actor,
    loaded_version: ModelVersion | None = None,
) -> ModelDeploymentOut:
    """创建对外模型部署。Args: session, payload, actor, loaded_version。"""
    version = (
        loaded_version
        if loaded_version is not None
        else await model_version_crud.get(session, payload.model_version_id)
    )
    if version is None:
        raise ModelVersionNotFound("模型版本不存在")
    await pipeline_crud.lock(session, version.pipeline_id)
    return await create_deployment_locked(
        session, payload=payload, actor=actor, version=version
    )


async def create_deployment_locked(
    session: AsyncSession,
    *,
    payload: ModelDeploymentCreateIn,
    actor: Actor,
    version: ModelVersion,
    should_check_existing: bool = True,
) -> ModelDeploymentOut:
    """在已锁定工作流的事务中校验版本并创建对外部署。

    Args: session, payload, actor, version, should_check_existing。
    """
    active = await require_active_version(
        session, payload.model_version_id, loaded=version
    )
    if not active.servable:
        raise ModelVersionUnservable("请选择可服务的模型版本")
    if should_check_existing and await deployment_crud.for_pipeline(
        session, active.pipeline_id
    ):
        raise WorkflowDeploymentConflict(
            "此工作流已有发布入口，请在已有部署上切换模型版本"
        )
    row = deployment_crud.add(
        session,
        ModelingDeployment(
            code=payload.code,
            revision=1,
            model_version_id=(
                None if active.task == "rule_calculation" else active.id
            ),
            rule_version_id=(
                active.id if active.task == "rule_calculation" else None
            ),
            name=payload.name,
            description=payload.description,
            max_rows_per_call=payload.max_rows_per_call,
            rate_limit_per_minute=payload.rate_limit_per_minute,
            created_by=actor.user_id or None,
            created_by_name=actor.name,
        ),
    )
    try:
        await session.flush()
    except IntegrityError as error:
        if not violates(error, DEPLOYMENT_CODE_CONSTRAINT):
            raise
        raise DeploymentCodeTaken(
            f"对外标识「{payload.code}」已经被别的服务占了"
        ) from error
    return _present(_Presented(row=row, version=active, key_count=0))


async def require_deployment(
    session: AsyncSession, deployment_id: uuid.UUID
) -> ModelingDeployment:
    """按主键读取部署记录，不存在时抛出未找到错误。

    Args: session, deployment_id。
    """
    row = await deployment_crud.get(session, deployment_id)
    if row is None:
        raise DeploymentNotFound("这个对外服务不存在")
    return row


async def present_loaded(
    session: AsyncSession,
    row: ModelingDeployment,
    version: ModelVersion,
) -> ModelDeploymentOut:
    """根据已加载的部署与版本组装对外输出结构。

    Args: session, row, version。
    """
    counts = await query_crud.api_key_counts(session, [row.id])
    return _present(
        _Presented(row=row, version=version, key_count=counts.get(row.id, 0))
    )


async def get_deployment(
    session: AsyncSession, deployment_id: uuid.UUID
) -> ModelDeploymentOut:
    """获取单个对外部署详情。Args: session, deployment_id。"""
    row = await require_deployment(session, deployment_id)
    version = await require_deployment_version(session, row)
    return await present_loaded(session, row, version)


async def update_deployment(
    session: AsyncSession,
    deployment_id: uuid.UUID,
    payload: ModelDeploymentUpdateIn,
    actor: Actor,
) -> ModelDeploymentOut:
    """修改部署的元数据和固定版本。

    Args: session, deployment_id, payload, actor。
    """
    row, active_version = await lock_deployment(session, deployment_id)
    target = payload.model_version_id
    if target is not None and target != row.effective_version_id:
        if payload.expected_revision is None:
            raise DeploymentRevisionConflict("切换版本需要当前部署修订号")
        active_version = await change_version(
            session,
            row,
            DeploymentSwitchIn(
                expected_revision=payload.expected_revision,
                model_version_id=target,
                is_signature_change_confirmed=payload.is_signature_change_confirmed,
            ),
            actor,
            source=active_version,
        )
    else:
        require_revision(row, payload.expected_revision)
        if target is None or payload.model_fields_set - {
            "expected_revision",
            "model_version_id",
            "is_signature_change_confirmed",
        }:
            row.revision = (row.revision or 1) + 1
    _apply_patch(row, payload)
    await session.flush()
    return await present_loaded(session, row, active_version)


def _apply_patch(
    row: ModelingDeployment, payload: ModelDeploymentUpdateIn
) -> None:
    """将更新字段应用到部署记录。Args: row, payload。"""
    if payload.name is not None:
        row.name = payload.name
    if "description" in payload.model_fields_set:
        row.description = payload.description
    if payload.is_enabled is not None:
        row.is_enabled = payload.is_enabled
    if payload.max_rows_per_call is not None:
        row.max_rows_per_call = payload.max_rows_per_call
    if payload.rate_limit_per_minute is not None:
        row.rate_limit_per_minute = payload.rate_limit_per_minute


async def delete_deployment(
    session: AsyncSession,
    deployment_id: uuid.UUID,
    *,
    actor: Actor | None = None,
) -> None:
    """删除对外部署及其关联密钥与调用记录。

    Args: session, deployment_id, actor。
    """
    row, _ = await lock_deployment(session, deployment_id)
    if await deletion_crud.has_pending_publication(session, [row.id]):
        raise WorkflowDeploymentConflict(
            "该部署仍有待完成的自动发布任务，请等待发布完成后再删除"
        )
    record_audit(
        session,
        actor or Actor(user_id="system", name="system"),
        "deployment_deleted",
        row.id,
        (
            {
                "code": row.code,
                "name": row.name,
                "model_version_id": str(row.effective_version_id),
                "revision": row.revision or 1,
            },
            None,
        ),
    )
    await deployment_crud.delete(session, row)


async def delete_deployment_command(
    session: AsyncSession,
    deployment_id: uuid.UUID,
    *,
    actor: Actor | None = None,
) -> CommandResourceOut:
    """执行删除对外部署命令并返回资源标识。

    Args: session, deployment_id, actor。
    """
    await delete_deployment(session, deployment_id, actor=actor)
    return CommandResourceOut(id=deployment_id)


async def create_key(
    session: AsyncSession,
    *,
    deployment_id: uuid.UUID,
) -> NoReturn:
    """拒绝签发独立部署密钥。Args: session, deployment_id。"""
    await require_deployment(session, deployment_id)
    raise DeploymentKeysRetired(
        "模型调用已统一使用用户 APIKey，请通过 Authorization: Bearer 携带"
    )


async def list_keys(
    session: AsyncSession, deployment_id: uuid.UUID
) -> list[ModelApiKeyOut]:
    """列出指定部署下的历史密钥信息。Args: session, deployment_id。"""
    row = await require_deployment(session, deployment_id)
    rows = await api_key_crud.list_by_deployment(session, row.id)
    return [_to_key_out(item) for item in rows]


async def revoke_key(
    session: AsyncSession, *, deployment_id: uuid.UUID, key_id: uuid.UUID
) -> ModelApiKeyOut:
    """撤销指定部署下的密钥。Args: session, deployment_id, key_id。"""
    row = await api_key_crud.get(session, key_id)
    if row is None or row.deployment_id != deployment_id:
        raise ApiKeyNotFound("这把密钥不存在")
    if row.revoked_at is None:
        row.revoked_at = datetime.now(UTC)
    await session.flush()
    return _to_key_out(row)


async def daily_stats(
    session: AsyncSession, deployment_id: uuid.UUID
) -> list[ModelCallStatOut]:
    """获取部署近期的按天调用量与失败量统计。Args: session, deployment_id。"""
    row = await require_deployment(session, deployment_id)
    since = datetime.now(UTC) - timedelta(days=STATS_WINDOW_DAYS)
    rows = await call_log_crud.daily_counts(session, row.id, since)
    return [
        ModelCallStatOut(day=day, total=total, failed=failed)
        for day, total, failed in rows
    ]


async def lock_deployment(
    session: AsyncSession,
    deployment_id: uuid.UUID,
) -> tuple[ModelingDeployment, ModelVersion]:
    """锁定部署及其所属工作流并返回最新部署与关联版本。

    Args: session, deployment_id。
    """
    row = await deployment_crud.get(session, deployment_id)
    if row is None:
        raise DeploymentNotFound("部署不存在")
    version = await require_deployment_version(session, row)
    await pipeline_crud.lock(session, version.pipeline_id)
    locked = await deployment_crud.get_for_update(session, deployment_id)
    if locked is None:
        raise DeploymentNotFound("部署不存在")
    if locked.effective_version_id != version.id:
        version = await require_deployment_version(session, locked)
    return locked, version


def _present(found: _Presented) -> ModelDeploymentOut:
    """将部署信息转换为对外输出结构。Args: found。"""
    row = found.row
    return ModelDeploymentOut(
        id=row.id,
        code=row.code,
        revision=row.revision or 1,
        model_version_id=row.effective_version_id,
        model_name=found.version.name,
        model_version=found.version.version,
        task=cast("ModelTask", found.version.task),
        invoke_url=invoke_url(row.code, cast("ModelTask", found.version.task)),
        signature_url=signature_url(row.code),
        name=row.name,
        description=row.description,
        is_enabled=row.is_enabled,
        is_servable=found.version.servable,
        unservable_reason=found.version.unservable_reason,
        max_rows_per_call=row.max_rows_per_call,
        rate_limit_per_minute=row.rate_limit_per_minute,
        key_count=found.key_count,
        created_by_name=row.created_by_name,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def present_for_version(
    rows: list[ModelingDeployment],
    version: ModelVersion,
    keys: dict[uuid.UUID, int],
) -> list[ModelDeploymentOut]:
    """将同版本下的部署列表转换为对外输出结构。

    Args: rows, version, keys。
    """
    return [
        _present(
            _Presented(row=row, version=version, key_count=keys.get(row.id, 0))
        )
        for row in rows
    ]


def _to_key_out(row: ModelingApiKey) -> ModelApiKeyOut:
    """将密钥记录转换为对外输出结构。Args: row。"""
    return ModelApiKeyOut(
        id=row.id,
        deployment_id=row.deployment_id,
        name=row.name,
        key_prefix=row.key_prefix,
        expires_at=row.expires_at,
        revoked_at=row.revoked_at,
        last_used_at=row.last_used_at,
        created_by_name=row.created_by_name,
        created_at=row.created_at,
    )


def present_deployment_pairs(
    rows: list[tuple[ModelingDeployment, ModelVersion]],
    keys: dict[uuid.UUID, int],
) -> list[ModelDeploymentOut]:
    """将部署与版本配对列表转换为对外输出结构。

    Args: rows, keys。
    """
    return [
        _present(
            _Presented(row=row, version=version, key_count=keys.get(row.id, 0))
        )
        for row, version in rows
    ]
