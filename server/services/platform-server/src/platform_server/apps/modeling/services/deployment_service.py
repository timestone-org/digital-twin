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

# 调用量默认回看多少天
STATS_WINDOW_DAYS = 30
DEPLOYMENT_CODE_CONSTRAINT = "uq_modeling_deployments_code"


@dataclass(frozen=True)
class _Presented:
    """一个部署加上展示要用的那几样。"""

    row: ModelingDeployment
    version: ModelVersion
    key_count: int


async def create_deployment(
    session: AsyncSession, *, payload: ModelDeploymentCreateIn, actor: Actor
) -> ModelDeploymentOut:
    """开一个对外服务。

    ⚠ `code` 撞车靠数据库上的唯一约束判，不靠先查一次：并发建同名时先查那次
    两边都会说「没占用」。
    Args: session, payload, actor。
    """
    version = await model_version_crud.get(session, payload.model_version_id)
    if version is None:
        raise ModelVersionNotFound("模型版本不存在")
    await pipeline_crud.lock(session, version.pipeline_id)
    version = await require_active_version(session, payload.model_version_id)
    if not version.servable:
        raise ModelVersionUnservable("请选择可服务的模型版本")
    if await deployment_crud.for_pipeline(session, version.pipeline_id):
        raise WorkflowDeploymentConflict(
            "此工作流已有发布入口，请在已有部署上切换模型版本"
        )
    row = deployment_crud.add(
        session,
        ModelingDeployment(
            code=payload.code,
            revision=1,
            model_version_id=(
                None if version.task == "rule_calculation" else version.id
            ),
            rule_version_id=(
                version.id if version.task == "rule_calculation" else None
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
    return _present(_Presented(row=row, version=version, key_count=0))


async def get_deployment(
    session: AsyncSession, deployment_id: uuid.UUID
) -> ModelDeploymentOut:
    """一个对外服务的详情。

    Args: session, deployment_id。
    """
    return _present(await _presented(session, deployment_id))


async def update_deployment(
    session: AsyncSession,
    deployment_id: uuid.UUID,
    payload: ModelDeploymentUpdateIn,
    actor: Actor,
) -> ModelDeploymentOut:
    """修改部署的元数据和固定版本。

    Args: session, deployment_id, payload, actor。
    """
    row = await lock_deployment(session, deployment_id)
    target = payload.model_version_id
    if target is not None and target != row.effective_version_id:
        if payload.expected_revision is None:
            raise DeploymentRevisionConflict("切换版本需要当前部署修订号")
        await change_version(
            session,
            row,
            DeploymentSwitchIn(
                expected_revision=payload.expected_revision,
                model_version_id=target,
                is_signature_change_confirmed=payload.is_signature_change_confirmed,
            ),
            actor,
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
    return await get_deployment(session, deployment_id)


def _apply_patch(
    row: ModelingDeployment, payload: ModelDeploymentUpdateIn
) -> None:
    """把补丁里给了的那几格写上去。

    Args: row, payload。
    """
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
    session: AsyncSession, deployment_id: uuid.UUID
) -> None:
    """删一个对外服务。密钥与调用记录跟着删。

    ⚠ 删了之后那个 URL 立刻 404。对方系统会当场报错——这正是要的：
    停一段时间再删的话，那段时间里对方以为还通着。
    Args: session, deployment_id。
    """
    found = await _presented(session, deployment_id, should_lock=True)
    await deployment_crud.delete(session, found.row)


async def delete_deployment_command(
    session: AsyncSession, deployment_id: uuid.UUID
) -> CommandResourceOut:
    await delete_deployment(session, deployment_id)
    return CommandResourceOut(id=deployment_id)


async def create_key(
    session: AsyncSession,
    *,
    deployment_id: uuid.UUID,
) -> NoReturn:
    """拒绝签发独立部署密钥。Args: session, deployment_id。"""
    await _presented(session, deployment_id)
    raise DeploymentKeysRetired(
        "模型调用已统一使用用户 APIKey，请通过 Authorization: Bearer 携带"
    )


async def list_keys(
    session: AsyncSession, deployment_id: uuid.UUID
) -> list[ModelApiKeyOut]:
    """一个部署下的全部密钥。⚠ 一把明文都没有。

    Args: session, deployment_id。
    """
    found = await _presented(session, deployment_id)
    rows = await api_key_crud.list_by_deployment(session, found.row.id)
    return [_to_key_out(row) for row in rows]


async def revoke_key(
    session: AsyncSession, *, deployment_id: uuid.UUID, key_id: uuid.UUID
) -> ModelApiKeyOut:
    """撤销一把钥匙。立刻生效。

    ⚠ 撤销是打标记不是删行：删了之后调用记录里的那一列会置空，
    「哪把钥匙在被谁用」就查不出来了。
    Args: session, deployment_id, key_id。
    """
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
    """近一个月按天的调用量与出错量。

    Args: session, deployment_id。
    """
    found = await _presented(session, deployment_id)
    since = datetime.now(UTC) - timedelta(days=STATS_WINDOW_DAYS)
    rows = await call_log_crud.daily_counts(session, found.row.id, since)
    return [
        ModelCallStatOut(day=day, total=total, failed=failed)
        for day, total, failed in rows
    ]


async def _presented(
    session: AsyncSession,
    deployment_id: uuid.UUID,
    *,
    should_lock: bool = False,
) -> _Presented:
    """取一个部署连同它钉的版本与密钥数；缺任何一样都当作不存在。

    Args: session, deployment_id。
    """
    row = (
        await lock_deployment(session, deployment_id)
        if should_lock
        else await deployment_crud.get(session, deployment_id)
    )
    if row is None:
        raise DeploymentNotFound("这个对外服务不存在")
    version = await model_version_crud.get(session, row.effective_version_id)
    if version is None:  # pragma: no cover —— 外键是 RESTRICT，删不掉
        raise DeploymentNotFound("这个对外服务钉的模型版本已不存在")
    keys = await api_key_crud.list_by_deployment(session, row.id)
    return _Presented(row=row, version=version, key_count=len(keys))


async def lock_deployment(
    session: AsyncSession,
    deployment_id: uuid.UUID,
) -> ModelingDeployment:
    row = await deployment_crud.get(session, deployment_id)
    if row is None:
        raise DeploymentNotFound("部署不存在")
    version = await model_version_crud.get(session, row.effective_version_id)
    if version is None:
        raise ModelVersionNotFound("模型版本不存在")
    await pipeline_crud.lock(session, version.pipeline_id)
    locked = await deployment_crud.get_for_update(session, deployment_id)
    if locked is None:
        raise DeploymentNotFound("部署不存在")
    return locked


def _present(found: _Presented) -> ModelDeploymentOut:
    """摆成对外的形状。

    Args: found。
    """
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
    return [
        _present(
            _Presented(row=row, version=version, key_count=keys.get(row.id, 0))
        )
        for row in rows
    ]


def _to_key_out(row: ModelingApiKey) -> ModelApiKeyOut:
    """摆成对外的形状。⚠ 没有明文这一格。

    Args: row。
    """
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
    return [
        _present(
            _Presented(row=row, version=version, key_count=keys.get(row.id, 0))
        )
        for row, version in rows
    ]
