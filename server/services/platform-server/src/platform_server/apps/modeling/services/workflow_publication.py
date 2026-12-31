"""提供工作流训练模型版本的封存与稳定入口发布协调能力。"""

import uuid
from dataclasses import dataclass, field
from functools import partial
from typing import TYPE_CHECKING

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from lib.logging import get_logger
from lib.objectstore import ObjectStore
from platform_server.apps.modeling.crud import (
    deployment_crud,
    model_version_crud,
    pipeline_crud,
    run_crud,
)
from platform_server.apps.modeling.errors import (
    ModelVersionUnservable,
    RunNotFound,
    RunNotPublishable,
)
from platform_server.apps.modeling.management_errors import (
    DeploymentRevisionConflict,
    WorkflowDeploymentConflict,
)
from platform_server.apps.modeling.models import ModelVersion
from platform_server.apps.modeling.schemas import (
    ModelDeploymentCreateIn,
    ModelDeploymentOut,
    ModelVersionCreateIn,
    ModelVersionOut,
    ModelVersionUpdateIn,
)
from platform_server.apps.modeling.schemas.management import DeploymentSwitchIn
from platform_server.apps.modeling.schemas.run import RunDeployIn
from platform_server.apps.modeling.services import (
    artifact_cleanup,
    deployment_service,
    deployment_switch,
    model_service,
    promotion_validation,
)
from platform_server.apps.modeling.services.pipeline_service import (
    Actor,
    require_pipeline,
)
from platform_server.apps.modeling.services.sessions import Sessions
from platform_server.apps.modeling.services.template_service import record_audit

if TYPE_CHECKING:
    from platform_server.apps.modeling.services.command_gate import (
        DurableModelingGate,
    )
    from platform_server.apps.modeling.services.inference_pool import (
        InferencePool,
    )
    from platform_server.apps.modeling.services.run_pool import NodePool

_logger = get_logger("platform.modeling.publication")


@dataclass(frozen=True)
class PublicationContext:
    """封装模型版本保存与发布所需的外部依赖上下文。"""

    sessions: Sessions
    actor: Actor
    store: ObjectStore | None
    inference: "InferencePool | None" = None
    pool: "NodePool | None" = None


@dataclass
class VersionPublicationCommand:
    """协调模型版本产物准备与事务内封存的幂等命令。"""

    session: AsyncSession
    payload: ModelVersionCreateIn
    context: PublicationContext
    _prepared: model_service.PreparedVersion | None = field(
        default=None, init=False
    )

    async def run(self, write: "DurableModelingGate") -> ModelVersionOut:
        """执行并确认模型版本发布命令。Args: write。"""
        return await write.run_once(
            endpoint="modeling.publish_version",
            model=ModelVersionOut,
            action=self.execute,
            prepare=self.prepare,
            transaction=partial(
                artifact_cleanup.publication_transaction,
                self.session,
                self.context.store,
                lambda: _key_of(self._prepared),
            ),
        )

    async def prepare(self) -> None:
        """在写事务前准备待封存的模型产物。"""
        self._prepared = await _prepare_version(
            self.context, self.payload.run_id, self.payload
        )

    async def execute(self) -> ModelVersionOut:
        """保存新模型版本或更新已有版本元数据。"""
        if self._prepared is not None:
            return await model_service.save_prepared_version(
                self.session,
                self._prepared,
                is_reusing_existing=True,
                store=self.context.store,
            )
        existing = await model_version_crud.get_by_run(
            self.session, self.payload.run_id
        )
        if existing is None:
            raise RunNotPublishable("模型版本已变更，请重新发起发布")
        return await model_service.update_version_metadata(
            self.session,
            version_id=existing.id,
            payload=ModelVersionUpdateIn(
                name=self.payload.name, description=self.payload.description
            ),
            loaded=existing,
        )


@dataclass
class RunDeploymentCommand:
    """协调训练产物准备与工作流稳定入口发布的幂等命令。"""

    session: AsyncSession
    run_id: uuid.UUID
    payload: RunDeployIn
    context: PublicationContext
    _prepared: model_service.PreparedVersion | None = field(
        default=None, init=False
    )

    async def run(self, write: "DurableModelingGate") -> ModelDeploymentOut:
        """执行并确认工作流模型部署命令。Args: write。"""
        return await write.run_once(
            endpoint=f"modeling.deploy_run.{self.run_id}",
            model=ModelDeploymentOut,
            action=self.execute,
            prepare=self.prepare,
            transaction=partial(
                artifact_cleanup.publication_transaction,
                self.session,
                self.context.store,
                lambda: _key_of(self._prepared),
            ),
        )

    async def prepare(self) -> None:
        """在写事务前准备部署所需的模型产物。"""
        self._prepared = await _prepare_version(self.context, self.run_id)

    async def execute(self) -> ModelDeploymentOut:
        """按需保存模型版本并将工作流部署切换至该版本。"""
        saved: ModelVersion | None = None
        if self._prepared is not None:
            saved = await model_service.save_prepared_row(
                self.session,
                self._prepared,
                is_reusing_existing=True,
                store=self.context.store,
            )
        return await deploy_run(
            self.session,
            self.run_id,
            self.payload,
            self.context.actor,
            version=saved,
        )


async def deploy_run(
    session: AsyncSession,
    run_id: uuid.UUID,
    payload: RunDeployIn,
    actor: Actor,
    *,
    version: ModelVersion | None = None,
) -> ModelDeploymentOut:
    """将已封存的训练版本发布至工作流稳定入口。

    Args: session, run_id, payload, actor, version。
    """
    resolved = (
        version
        if version is not None
        else await model_version_crud.get_by_run(session, run_id)
    )
    if resolved is None:
        raise RunNotPublishable("模型版本已变更，请重新发起发布")
    result = await _deploy_version(session, resolved, payload, actor)
    run = await run_crud.get(session, run_id)
    if run is not None:
        run.publication_status = "published"
        run.publication_error = None
        run.promotion_validation = None
    record_audit(
        session,
        actor,
        "workflow_model_published",
        resolved.pipeline_id,
        (
            None,
            {
                "run_id": str(run_id),
                "model_version_id": str(resolved.id),
                "deployment_id": str(result.id),
            },
        ),
    )
    return result


async def _deploy_version(
    session: AsyncSession,
    version: ModelVersion,
    payload: RunDeployIn,
    actor: Actor,
) -> ModelDeploymentOut:
    """创建或切换工作流唯一部署入口至指定版本。

    Args: session, version, payload, actor。
    """
    if not version.servable:
        raise ModelVersionUnservable(
            version.unservable_reason or "该训练模型不能部署"
        )
    await pipeline_crud.lock(session, version.pipeline_id)
    rows = await deployment_crud.for_pipeline(session, version.pipeline_id)
    if len(rows) > 1:
        raise WorkflowDeploymentConflict(
            "此工作流存在多个历史部署，请先清理至一个发布入口"
        )
    if rows:
        return await deployment_switch.switch_deployment_locked(
            session,
            rows[0].id,
            DeploymentSwitchIn(
                expected_revision=rows[0].revision or 1,
                model_version_id=version.id,
                is_signature_change_confirmed=payload.is_signature_change_confirmed,
            ),
            actor,
            target=version,
        )
    pipeline = await require_pipeline(session, version.pipeline_id)
    return await deployment_service.create_deployment_locked(
        session,
        payload=ModelDeploymentCreateIn(
            code=f"workflow-{pipeline.id.hex}",
            name=pipeline.name,
            model_version_id=version.id,
            description=pipeline.description,
        ),
        actor=actor,
        version=version,
        should_check_existing=False,
    )


async def complete_training(
    sessions: Sessions,
    run_id: uuid.UUID,
    store: ObjectStore | None = None,
    *,
    pool: "NodePool | None" = None,
) -> None:
    """在训练成功后保存模型版本并按配置触发自动发布。

    Args: sessions, run_id, store, pool。
    """
    async with sessions.session() as session:
        run = await run_crud.get(session, run_id)
        if run is None or run.publication_status != "pending":
            return
        if run.status != "succeeded":
            if run.status in {"failed", "cancelled"}:
                run.publication_status = "skipped"
                run.publication_error = "训练未成功，已保留现有发布模型"
            return
        actor = Actor(
            user_id=run.created_by or "", name=run.created_by_name or "系统"
        )
        should_publish = bool(run.auto_publish)
    try:
        context = PublicationContext(sessions, actor, store, pool=pool)
        await _save_training_version(context, run_id)
        if should_publish:
            await _auto_deploy(context, run_id, pool)
        else:
            await _record_failure(sessions, run_id, "not_requested", None)
    except RunNotPublishable as error:
        await _record_failure(sessions, run_id, "skipped", error.message)
    except AppError as error:
        await _record_failure(sessions, run_id, "failed", error.message)
    except Exception as error:
        _logger.warning(
            "modeling_training_publication_failed",
            "训练后保存或发布模型失败",
            run_id=str(run_id),
            error=error,
        )
        await _record_failure(
            sessions,
            run_id,
            "failed",
            "训练完成，但保存或发布模型失败，请手动核查后发布",
        )


async def _auto_deploy(
    context: PublicationContext, run_id: uuid.UUID, pool: "NodePool | None"
) -> None:
    """校验上线条件并执行训练后自动发布。Args: context, run_id, pool。"""
    reason = await promotion_validation.rejection_reason(
        context.sessions, run_id, context.store, pool
    )
    async with context.sessions.session() as session:
        if not await _require_expected_deployment(session, run_id):
            return
        if reason:
            await _set_result(session, run_id, "skipped", reason)
        else:
            await deploy_run(session, run_id, RunDeployIn(), context.actor)


async def _save_training_version(
    context: PublicationContext,
    run_id: uuid.UUID,
) -> None:
    """为训练结果准备产物并保存模型版本记录。Args: context, run_id。"""
    prepared = await _prepare_version(context, run_id)
    if prepared is None:
        return
    async with (
        context.sessions.session() as session,
        artifact_cleanup.publication_transaction(
            session, context.store, lambda: prepared.object_key
        ),
    ):
        version = await model_service.save_prepared_row(
            session, prepared, is_reusing_existing=True, store=context.store
        )
        record_audit(
            session,
            context.actor,
            "training_model_saved",
            version.pipeline_id,
            (
                None,
                {"run_id": str(run_id), "model_version_id": str(version.id)},
            ),
        )


def _key_of(prepared: model_service.PreparedVersion | None) -> str:
    """读取待封存产物的对象键，空对象时返回空串。Args: prepared。"""
    return "" if prepared is None else prepared.object_key


async def _prepare_version(
    context: PublicationContext,
    run_id: uuid.UUID,
    payload: ModelVersionCreateIn | None = None,
) -> model_service.PreparedVersion | None:
    """若运行尚未生成版本则准备待保存的模型产物。

    Args: context, run_id, payload。
    """
    async with context.sessions.session() as session:
        if await model_version_crud.get_by_run(session, run_id) is not None:
            return None
        source = await model_service.load_version_source(
            session, run_id, should_check_existing=False
        )
        if payload is None:
            pipeline = await require_pipeline(session, source.run.pipeline_id)
            payload = ModelVersionCreateIn(run_id=run_id, name=pipeline.name)
    return await model_service.prepare_version(
        source,
        payload,
        context.actor,
        context.store,
        inference=context.inference,
        pool=context.pool,
    )


async def _require_expected_deployment(
    session: AsyncSession,
    run_id: uuid.UUID,
) -> bool:
    """校验发布入口在训练期间未被并发修改。Args: session, run_id。"""
    run = await run_crud.get(session, run_id)
    if run is None:
        raise RunNotFound("训练记录不存在")
    await pipeline_crud.lock(session, run.pipeline_id)
    await session.refresh(run)
    if run.publication_status != "pending":
        return False
    rows = await deployment_crud.for_pipeline(session, run.pipeline_id)
    if len(rows) > 1:
        raise WorkflowDeploymentConflict("工作流存在多个历史部署，请先清理")
    expected = run.publication_expected_revision
    if expected is None:
        return True
    if not rows and expected == 0:
        return True
    if (
        rows
        and rows[0].id == run.publication_deployment_id
        and (rows[0].revision or 1) == expected
    ):
        return True
    raise DeploymentRevisionConflict(
        "训练期间发布入口已被修改，已保留当前部署，请手动核对后发布"
    )


async def _record_failure(
    sessions: Sessions,
    run_id: uuid.UUID,
    status: str,
    message: str | None,
) -> None:
    """在独立会话中写入训练发布状态与说明。

    Args: sessions, run_id, status, message。
    """
    async with sessions.session() as session:
        await _set_result(session, run_id, status, message)


async def _set_result(
    session: AsyncSession,
    run_id: uuid.UUID,
    status: str,
    message: str | None,
) -> None:
    """更新待处理运行记录的发布结果状态。

    Args: session, run_id, status, message。
    """
    run = await run_crud.get(session, run_id)
    if run is not None and run.publication_status == "pending":
        run.publication_status = status
        run.publication_error = message
        run.promotion_validation = None
