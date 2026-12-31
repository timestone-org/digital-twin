"""建模删除范围的预览、加锁复核与事务内清理。"""

import hashlib
import json
import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.errors import PermissionDenied
from platform_server.apps.hvac.services import has_workflow_version_bindings
from platform_server.apps.modeling.catalog import MODELING_PUBLISH
from platform_server.apps.modeling.crud import (
    artifact_cleanup,
    management_state,
    pipeline_crud,
    run_crud,
    schedule,
)
from platform_server.apps.modeling.crud import (
    deletion as deletion_crud,
)
from platform_server.apps.modeling.crud.deletion import RunReference
from platform_server.apps.modeling.errors import (
    ModelVersionInUse,
    ModelVersionNotFound,
    PipelineNotFound,
    RunNotFound,
)
from platform_server.apps.modeling.management_errors import (
    DeletionImpactChanged,
    RunNotDeletable,
)
from platform_server.apps.modeling.models import ModelingDeployment
from platform_server.apps.modeling.protocols import ACTIVE_RUN_STATUSES
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.schemas.deletion import (
    DeletionTarget,
    ModelingDeletionDeploymentOut,
    ModelingDeletionImpactOut,
)
from platform_server.apps.modeling.services import (
    artifact_store,
)
from platform_server.apps.modeling.services.pipeline_service import (
    Actor,
    remove_pipeline,
    require_pipeline,
)
from platform_server.apps.modeling.services.template_service import record_audit

# 存在进行中任务时的阻塞提示
_ACTIVE = "训练或模型发布仍在进行，请等待完成后重新预览"
# 存在台账公式绑定时的阻塞提示
_BINDINGS = "模型仍被台账公式绑定，请先手动解绑"
# 存在空调预测绑定时的阻塞提示
_HVAC = "模型仍用于空调预测，请先解除绑定"
# 缺少模型发布权限时的阻塞提示
_PUBLISH = "删除工作流下的模型需要模型发布权限"


@dataclass(frozen=True)
class DeletionContext:
    """封装执行删除操作所需的调用方与来源信息。"""

    caller: CallerContext
    source_ip: str | None


@dataclass(frozen=True)
class _Plan:
    """描述一次删除操作覆盖的资源范围与阻塞状态。"""

    run_ids: list[uuid.UUID]
    version_ids: list[uuid.UUID]
    deployments: list[ModelingDeployment]
    switch_ids: list[uuid.UUID]
    formula_codes: list[str]
    has_hvac_bindings: bool
    schedule_revision: int | None
    has_active_run: bool

    def impact(
        self, target: DeletionTarget, caller: CallerContext
    ) -> ModelingDeletionImpactOut:
        """将实际删除范围投影为确认所需字段。Args: target, caller。"""
        return ModelingDeletionImpactOut(
            run_count=len(self.run_ids),
            version_count=len(self.version_ids),
            switch_count=len(self.switch_ids),
            has_schedule=self.schedule_revision is not None,
            deployments=[
                ModelingDeletionDeploymentOut(
                    id=row.id,
                    name=row.name,
                    code=row.code,
                    is_enabled=row.is_enabled,
                )
                for row in self.deployments
            ],
            formula_codes=self.formula_codes,
            blocked_reason=self.blocked_reason(target, caller),
            confirmation_token=self.token(target),
        )

    def blocked_reason(
        self, target: DeletionTarget, caller: CallerContext
    ) -> str | None:
        """返回阻止当前删除操作的原因文本。Args: target, caller。"""
        if self.needs_publish(target, caller):
            return _PUBLISH
        if self.has_active_run:
            return _ACTIVE
        if self.has_hvac_bindings:
            return _HVAC
        return _BINDINGS if self.formula_codes else None

    def needs_publish(
        self, target: DeletionTarget, caller: CallerContext
    ) -> bool:
        """判断删除操作是否需要模型发布权限。Args: target, caller。"""
        return (
            target.kind == "pipeline"
            and bool(self.version_ids)
            and MODELING_PUBLISH not in caller.permissions
        )

    def token(self, target: DeletionTarget) -> str:
        """固定本次确认的资源及部署修订。Args: target。"""
        snapshot = (
            target.kind,
            target.id,
            self.run_ids,
            self.version_ids,
            [(row.id, row.revision) for row in self.deployments],
            self.switch_ids,
            self.formula_codes,
            self.has_hvac_bindings,
            self.schedule_revision,
            self.has_active_run,
        )
        return hashlib.sha256(
            json.dumps(snapshot, default=str, separators=(",", ":")).encode()
        ).hexdigest()

    def artifact_keys(self) -> list[str]:
        """生成训练产物前缀和模型对象键。"""
        return [
            *(
                artifact_store.run_prefix(str(identity))
                for identity in self.run_ids
            ),
            *(
                artifact_store.model_key(str(identity))
                for identity in self.version_ids
            ),
        ]


async def preview(
    session: AsyncSession, target: DeletionTarget, caller: CallerContext
) -> ModelingDeletionImpactOut:
    """读取删除范围及阻塞原因。Args: session, target, caller。"""
    if target.kind == "pipeline":
        await require_pipeline(session, target.id)
    plan = await _plan(session, target, should_lock=False)
    return plan.impact(target, caller)


async def execute(
    session: AsyncSession,
    target: DeletionTarget,
    token: str,
    context: DeletionContext,
) -> CommandResourceOut:
    """核对确认范围后删除；Args: session, target, token, context。"""
    pipeline_id = await _pipeline_id(session, target)
    pipeline = await pipeline_crud.lock(session, pipeline_id)
    if pipeline is None:
        raise PipelineNotFound("工作流不存在")
    instance = await management_state.lock_instance(session, pipeline_id)
    plan = await _plan(session, target, should_lock=True)
    _require_confirmed(plan, target, token, context.caller)
    await deletion_crud.delete_related(
        session,
        switches=plan.switch_ids,
        deployment_ids=[row.id for row in plan.deployments],
        versions=plan.version_ids,
    )
    actor = Actor(
        str(context.caller.user_id), context.caller.username, context.source_ip
    )
    if target.kind == "pipeline":
        await remove_pipeline(
            session, pipeline, actor, locked_instance=instance
        )
    elif target.kind == "run":
        await run_crud.delete_by_ids(session, plan.run_ids)
    _audit(session, actor, target, plan)
    await session.flush()
    await artifact_cleanup.enqueue(session, plan.artifact_keys())
    return CommandResourceOut(id=target.id)


async def _pipeline_id(
    session: AsyncSession, target: DeletionTarget
) -> uuid.UUID:
    """解析删除目标所属的工作流标识。Args: session, target。"""
    if target.kind == "pipeline":
        return target.id
    found = await deletion_crud.pipeline_id(session, target)
    if found is not None:
        return found
    if target.kind == "run":
        raise RunNotFound("训练记录不存在")
    raise ModelVersionNotFound("模型版本不存在")


async def _plan(
    session: AsyncSession, target: DeletionTarget, *, should_lock: bool
) -> _Plan:
    """收集删除目标的关联资源并生成删除计划。

    Args: session, target, should_lock。
    """
    runs = await deletion_crud.runs(session, target, should_lock=should_lock)
    versions = await deletion_crud.version_ids(
        session, target, should_lock=should_lock
    )
    if target.kind == "run" and not runs:
        raise RunNotFound("训练记录不存在")
    if target.kind == "version" and not versions:
        raise ModelVersionNotFound("模型版本不存在")
    deployments = await deletion_crud.deployments(
        session, versions, should_lock=should_lock
    )
    deployment_ids = [row.id for row in deployments]
    switches = await deletion_crud.switch_ids(session, versions, deployment_ids)
    pending = await deletion_crud.has_pending_publication(
        session, deployment_ids
    )
    formulas = await deletion_crud.formula_codes(session, versions)
    rule = (
        await schedule.get(session, target.id)
        if target.kind == "pipeline"
        else None
    )
    return _Plan(
        run_ids=[run.id for run in runs] if target.kind != "version" else [],
        version_ids=versions,
        deployments=deployments,
        switch_ids=switches,
        formula_codes=formulas,
        has_hvac_bindings=await has_workflow_version_bindings(
            session, versions
        ),
        schedule_revision=rule.revision if rule else None,
        has_active_run=pending or any(_is_active(run) for run in runs),
    )


def _is_active(run: RunReference) -> bool:
    """判断训练记录是否仍处于活跃或待发布状态。Args: run。"""
    return (
        run.status in ACTIVE_RUN_STATUSES or run.publication_status == "pending"
    )


def _require_confirmed(
    plan: _Plan, target: DeletionTarget, token: str, caller: CallerContext
) -> None:
    """校验删除权限、阻塞条件与确认令牌。

    Args: plan, target, token, caller。
    """
    if plan.needs_publish(target, caller):
        raise PermissionDenied(_PUBLISH)
    if plan.has_active_run:
        raise RunNotDeletable(_ACTIVE)
    if plan.has_hvac_bindings:
        raise ModelVersionInUse(_HVAC)
    if plan.formula_codes:
        raise ModelVersionInUse(_BINDINGS)
    if plan.token(target) != token:
        raise DeletionImpactChanged("删除范围已变化，请重新预览并确认")


def _audit(
    session: AsyncSession, actor: Actor, target: DeletionTarget, plan: _Plan
) -> None:
    """记录级联删除操作的审计日志。Args: session, actor, target, plan。"""
    record_audit(
        session,
        actor,
        "modeling_cascade_deleted",
        target.id,
        (
            {
                "kind": target.kind,
                "run_count": len(plan.run_ids),
                "version_count": len(plan.version_ids),
                "switch_count": len(plan.switch_ids),
                "deployment_ids": [str(row.id) for row in plan.deployments],
                "had_schedule": plan.schedule_revision is not None,
            },
            None,
        ),
    )
