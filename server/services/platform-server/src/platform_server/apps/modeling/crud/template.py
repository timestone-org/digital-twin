"""模板版本与实例的数据访问与审计存储。"""

import uuid
from dataclasses import dataclass
from typing import cast

from sqlalchemy import ColumnElement, Select, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase, dialect_name_of
from platform_server.apps.modeling.models import (
    ModelingModelVersion,
    ModelingPipeline,
    ModelingRuleVersion,
    ModelingRun,
)
from platform_server.apps.modeling.models.template import (
    ModelingConfigurationAudit,
    ModelingInstance,
    ModelingTemplate,
)


@dataclass(frozen=True)
class InstanceRecord:
    """实例及其关联流水线、模板和最新运行的聚合记录。"""

    instance: ModelingInstance
    pipeline: ModelingPipeline
    template: ModelingTemplate
    latest_run: ModelingRun | None
    latest_model_version_id: uuid.UUID | None


class TemplateCrud(CrudBase[ModelingTemplate]):
    """建模模板的数据访问。"""

    def __init__(self) -> None:
        """初始化模板数据访问器。"""
        super().__init__(ModelingTemplate)

    async def lock(
        self, session: AsyncSession, template_id: uuid.UUID
    ) -> ModelingTemplate | None:
        """读取并锁定指定模板。Args: session, template_id。"""
        return await session.scalar(
            select(ModelingTemplate)
            .where(ModelingTemplate.id == template_id)
            .with_for_update()
        )

    async def page(
        self,
        session: AsyncSession,
        *,
        keyword: str | None,
        offset: int,
        limit: int,
    ) -> tuple[list[ModelingTemplate], int]:
        """按关键字分页查询模板与总数。

        Args: session, keyword, offset, limit。
        """
        statement = select(ModelingTemplate).order_by(
            ModelingTemplate.created_at.desc(), ModelingTemplate.id.desc()
        )
        if keyword:
            statement = statement.where(
                ModelingTemplate.name.icontains(keyword, autoescape=True)
                | ModelingTemplate.code.icontains(keyword, autoescape=True)
            )
        return await self.list_page(
            session, statement=statement, offset=offset, limit=limit
        )

    async def next_version(
        self, session: AsyncSession, pipeline_id: uuid.UUID
    ) -> int:
        """获取流水线的下一模板版本号。Args: session, pipeline_id。"""
        value = await session.scalar(
            select(func.max(ModelingTemplate.version)).where(
                ModelingTemplate.pipeline_id == pipeline_id
            )
        )
        return (value or 0) + 1

    async def detach_pipeline(
        self, session: AsyncSession, pipeline_id: uuid.UUID
    ) -> list[uuid.UUID]:
        """解除模板与来源流水线的关联并保留快照。Args: session, pipeline_id。"""
        if dialect_name_of(session) == "postgresql":
            identities = await session.scalars(
                update(ModelingTemplate)
                .where(ModelingTemplate.pipeline_id == pipeline_id)
                .values(
                    pipeline_id=None, updated_at=ModelingTemplate.updated_at
                )
                .returning(ModelingTemplate.id)
            )
            return sorted(identities.all())
        matched = sorted(
            (
                await session.scalars(
                    select(ModelingTemplate.id)
                    .where(ModelingTemplate.pipeline_id == pipeline_id)
                    .with_for_update()
                )
            ).all()
        )
        if not matched:
            return []
        await session.execute(
            update(ModelingTemplate)
            .where(ModelingTemplate.id.in_(matched))
            .values(pipeline_id=None, updated_at=ModelingTemplate.updated_at)
        )
        return matched


class InstanceCrud(CrudBase[ModelingInstance]):
    """模型实例的数据访问。"""

    def __init__(self) -> None:
        """初始化实例数据访问器。"""
        super().__init__(ModelingInstance)

    async def has_template_reference(
        self, session: AsyncSession, template_id: uuid.UUID
    ) -> bool:
        """检查模板是否仍被实例引用。Args: session, template_id。"""
        reference = select(ModelingInstance.id).where(
            ModelingInstance.template_id == template_id
        )
        return bool(await session.scalar(select(reference.exists())))

    async def lock(
        self, session: AsyncSession, instance_id: uuid.UUID
    ) -> ModelingInstance | None:
        """读取并锁定指定实例。Args: session, instance_id。"""
        return await session.scalar(
            select(ModelingInstance)
            .where(ModelingInstance.id == instance_id)
            .with_for_update()
        )

    async def record(
        self, session: AsyncSession, instance_id: uuid.UUID
    ) -> InstanceRecord | None:
        """查询指定实例的聚合记录。Args: session, instance_id。"""
        result = await session.execute(
            records_statement().where(ModelingInstance.id == instance_id)
        )
        row = result.one_or_none()
        return InstanceRecord(*row) if row else None


def records_statement() -> Select[
    tuple[
        ModelingInstance,
        ModelingPipeline,
        ModelingTemplate,
        ModelingRun,
        uuid.UUID | None,
    ]
]:
    """构建实例聚合查询语句。"""
    latest = (
        select(ModelingRun.id)
        .where(ModelingRun.pipeline_id == ModelingInstance.id)
        .order_by(ModelingRun.created_at.desc(), ModelingRun.id.desc())
        .limit(1)
        .correlate(ModelingInstance)
        .scalar_subquery()
    )
    published_version_id = cast(
        "ColumnElement[uuid.UUID | None]",
        func.coalesce(ModelingModelVersion.id, ModelingRuleVersion.id),
    )
    return (
        select(
            ModelingInstance,
            ModelingPipeline,
            ModelingTemplate,
            ModelingRun,
            published_version_id,
        )
        .join(ModelingPipeline, ModelingPipeline.id == ModelingInstance.id)
        .join(
            ModelingTemplate,
            ModelingTemplate.id == ModelingInstance.template_id,
        )
        .outerjoin(ModelingRun, ModelingRun.id == latest)
        .outerjoin(
            ModelingModelVersion, ModelingModelVersion.run_id == ModelingRun.id
        )
        .outerjoin(
            ModelingRuleVersion, ModelingRuleVersion.run_id == ModelingRun.id
        )
    )


def add_audit(session: AsyncSession, row: ModelingConfigurationAudit) -> None:
    """新增配置审计记录。Args: session, row。"""
    session.add(row)


async def lock_pipeline(
    session: AsyncSession, pipeline_id: uuid.UUID
) -> ModelingPipeline | None:
    """读取并锁定指定流水线。Args: session, pipeline_id。"""
    return await session.scalar(
        select(ModelingPipeline)
        .where(ModelingPipeline.id == pipeline_id)
        .with_for_update()
    )


templates = TemplateCrud()
instances = InstanceCrud()
