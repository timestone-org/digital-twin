"""按建模资源归属查询并删除关联记录。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import any_, bindparam, delete, false, or_, select
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import BindParameter, ColumnElement

from lib.db import dialect_name_of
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
    """待删除关联训练的摘要引用。"""

    id: uuid.UUID
    status: str
    publication_status: str | None


def _ids(values: list[uuid.UUID]) -> BindParameter[Sequence[uuid.UUID]]:
    """将 UUID 列表封装为数组查询参数。Args: values。"""
    return bindparam(None, values, type_=ARRAY(UUID(as_uuid=True)))


def _in_ids(
    column: Any, values: list[uuid.UUID], *, dialect_name: str
) -> ColumnElement[bool]:
    """构造跨方言的 UUID 集合成员判定表达式。

    Args: column, values, dialect_name。
    """
    if dialect_name == "postgresql":
        return column == any_(_ids(values))
    if not values:
        return false()
    return column.in_(values)


async def pipeline_id(
    session: AsyncSession, target: DeletionTarget
) -> uuid.UUID | None:
    """查询训练或版本所属工作流标识。Args: session, target。"""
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
    """查询删除目标关联的训练记录。

    Args: session, target, should_lock。
    """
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
    """查询删除目标关联的版本标识列表。

    Args: session, target, should_lock。
    """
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
    """查询引用指定版本的部署记录。

    Args: session, versions, should_lock。
    """
    row = ModelingDeployment
    dialect_name = dialect_name_of(session)
    statement = (
        select(row)
        .where(
            or_(
                _in_ids(
                    row.model_version_id, versions, dialect_name=dialect_name
                ),
                _in_ids(
                    row.rule_version_id, versions, dialect_name=dialect_name
                ),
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
    """查询受影响部署或版本关联的切换记录标识。

    Args: session, versions, deployment_ids。
    """
    row = ModelingDeploymentSwitch
    dialect_name = dialect_name_of(session)
    affected = (
        select(row.id)
        .where(
            or_(
                _in_ids(
                    row.deployment_id,
                    deployment_ids,
                    dialect_name=dialect_name,
                ),
                _in_ids(row.from_model_id, versions, dialect_name=dialect_name),
                _in_ids(row.from_rule_id, versions, dialect_name=dialect_name),
                _in_ids(row.to_model_id, versions, dialect_name=dialect_name),
                _in_ids(row.to_rule_id, versions, dialect_name=dialect_name),
            )
        )
        .cte(recursive=True)
    )
    closure = affected.union(
        select(row.id).join(affected, row.rollback_of_id == affected.c.id)
    )
    return list(
        await session.scalars(select(closure.c.id).order_by(closure.c.id))
    )


async def formula_codes(
    session: AsyncSession, versions: list[uuid.UUID]
) -> list[str]:
    """查询绑定指定版本的公式标识列表。Args: session, versions。"""
    row = ModelingBinding
    dialect_name = dialect_name_of(session)
    return list(
        await session.scalars(
            select(row.fx_code)
            .where(
                _in_ids(
                    row.model_version_id, versions, dialect_name=dialect_name
                )
            )
            .order_by(row.fx_code)
        )
    )


async def has_pending_publication(
    session: AsyncSession, deployment_ids: list[uuid.UUID]
) -> bool:
    """判断待删除部署是否仍被待发布训练引用。

    Args: session, deployment_ids。
    """
    if not deployment_ids:
        return False
    run = ModelingRun
    dialect_name = dialect_name_of(session)
    pending = select(run.id).where(
        _in_ids(
            run.publication_deployment_id,
            deployment_ids,
            dialect_name=dialect_name,
        ),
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
    """批量删除关联切换记录、部署和版本。

    Args: session, switches, deployment_ids, versions。
    """
    dialect_name = dialect_name_of(session)
    await session.execute(
        delete(ModelingDeploymentSwitch).where(
            _in_ids(
                ModelingDeploymentSwitch.id,
                switches,
                dialect_name=dialect_name,
            )
        )
    )
    await session.execute(
        delete(ModelingDeployment).where(
            _in_ids(
                ModelingDeployment.id,
                deployment_ids,
                dialect_name=dialect_name,
            )
        )
    )
    for row in (ModelingModelVersion, ModelingRuleVersion):
        await session.execute(
            delete(row).where(
                _in_ids(row.id, versions, dialect_name=dialect_name)
            )
        )
