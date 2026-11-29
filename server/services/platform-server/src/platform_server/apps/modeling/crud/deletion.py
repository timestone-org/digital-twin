"""按建模资源归属查询并删除关联记录。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import any_, bindparam, delete, or_, select
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import BindParameter

from platform_server.apps.modeling.crud.model_version import (
    identities_statement,
)
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelingDeployment,
    ModelingModelVersion,
    ModelingRuleVersion,
    ModelingRun,
)
from platform_server.apps.modeling.models.deployment_switch import (
    ModelingDeploymentSwitch,
)
from platform_server.apps.modeling.schemas.deletion import DeletionTarget


@dataclass(frozen=True)
class RunReference:
    id: uuid.UUID
    status: str
    publication_status: str | None


def _ids(values: list[uuid.UUID]) -> BindParameter[Sequence[uuid.UUID]]:
    return bindparam(None, values, type_=ARRAY(UUID(as_uuid=True)))


async def pipeline_id(
    session: AsyncSession, target: DeletionTarget
) -> uuid.UUID | None:
    """查训练或版本所属工作流。Args: session, target。"""
    if target.kind == "run":
        return await session.scalar(
            select(ModelingRun.pipeline_id).where(ModelingRun.id == target.id)
        )
    versions = identities_statement()
    found = await session.scalar(
        select(versions.c.pipeline_id).where(versions.c.id == target.id)
    )
    return found if isinstance(found, uuid.UUID) else None


async def runs(
    session: AsyncSession,
    target: DeletionTarget,
    *,
    should_lock: bool,
) -> list[RunReference]:
    row = ModelingRun
    statement = select(row.id, row.status, row.publication_status)
    if target.kind == "pipeline":
        statement = statement.where(row.pipeline_id == target.id)
    elif target.kind == "run":
        statement = statement.where(row.id == target.id)
    else:
        versions = identities_statement()
        statement = statement.where(
            row.id.in_(
                select(versions.c.run_id).where(versions.c.id == target.id)
            )
        )
    statement = statement.order_by(row.id)
    if should_lock:
        statement = statement.with_for_update()
    rows = await session.execute(statement)
    return [RunReference(*item) for item in rows.tuples()]


async def version_ids(
    session: AsyncSession,
    target: DeletionTarget,
    *,
    should_lock: bool,
) -> list[uuid.UUID]:
    result: list[uuid.UUID] = []
    for row in (ModelingModelVersion, ModelingRuleVersion):
        field = {
            "pipeline": row.pipeline_id,
            "run": row.run_id,
            "version": row.id,
        }[target.kind]
        statement = select(row.id).where(field == target.id).order_by(row.id)
        if should_lock:
            statement = statement.with_for_update()
        result.extend(await session.scalars(statement))
    return sorted(result)


async def deployments(
    session: AsyncSession, versions: list[uuid.UUID], *, should_lock: bool
) -> list[ModelingDeployment]:
    row = ModelingDeployment
    ids = _ids(versions)
    statement = (
        select(row)
        .where(
            or_(
                row.model_version_id == any_(ids),
                row.rule_version_id == any_(ids),
            )
        )
        .order_by(row.id)
    )
    if should_lock:
        statement = statement.with_for_update()
    return list(await session.scalars(statement))


async def switch_ids(
    session: AsyncSession,
    versions: list[uuid.UUID],
    deployment_ids: list[uuid.UUID],
) -> list[uuid.UUID]:
    row = ModelingDeploymentSwitch
    ids = _ids(versions)
    affected = (
        select(row.id)
        .where(
            or_(
                row.deployment_id == any_(_ids(deployment_ids)),
                row.from_model_id == any_(ids),
                row.from_rule_id == any_(ids),
                row.to_model_id == any_(ids),
                row.to_rule_id == any_(ids),
            )
        )
        .cte(recursive=True)
    )
    # 回滚记录本身也可能成为后续回滚的来源。
    closure = affected.union(
        select(row.id).join(affected, row.rollback_of_id == affected.c.id)
    )
    return list(
        await session.scalars(select(closure.c.id).order_by(closure.c.id))
    )


async def formula_codes(
    session: AsyncSession, versions: list[uuid.UUID]
) -> list[str]:
    row = ModelingBinding
    return list(
        await session.scalars(
            select(row.fx_code)
            .where(row.model_version_id == any_(_ids(versions)))
            .order_by(row.fx_code)
        )
    )


async def has_pending_publication(
    session: AsyncSession, deployment_ids: list[uuid.UUID]
) -> bool:
    """检测使用待删除部署作为发布目标的训练。Args: session, deployment_ids。"""
    if not deployment_ids:
        return False
    run = ModelingRun
    pending = select(run.id).where(
        run.publication_deployment_id == any_(_ids(deployment_ids)),
        run.publication_status == "pending",
        run.auto_publish.is_(True),
    )
    return bool(await session.scalar(select(pending.exists())))


async def delete_related(
    session: AsyncSession,
    *,
    switches: list[uuid.UUID],
    deployment_ids: list[uuid.UUID],
    versions: list[uuid.UUID],
) -> None:
    await session.execute(
        delete(ModelingDeploymentSwitch).where(
            ModelingDeploymentSwitch.id == any_(_ids(switches))
        )
    )
    await session.execute(
        delete(ModelingDeployment).where(
            ModelingDeployment.id == any_(_ids(deployment_ids))
        )
    )
    for row in (ModelingModelVersion, ModelingRuleVersion):
        await session.execute(delete(row).where(row.id == any_(_ids(versions))))
