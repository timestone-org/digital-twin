"""训练与规则版本的统一数据访问。"""

import uuid

from sqlalchemy import Subquery, func, or_, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelingModelVersion,
    ModelingPipeline,
    ModelingRuleVersion,
    ModelVersion,
)


def identities_statement() -> Subquery:
    """获取跨版本存储的统一基础字段查询。"""
    return union_all(
        select(
            ModelingModelVersion.id,
            ModelingModelVersion.version,
            ModelingModelVersion.pipeline_id,
            ModelingModelVersion.run_id,
            ModelingModelVersion.created_at,
            ModelingModelVersion.name,
            ModelingModelVersion.algo,
            ModelingModelVersion.description,
            ModelingModelVersion.task,
            ModelingModelVersion.servable,
            ModelingModelVersion.archived_at,
            ModelingModelVersion.folder_id,
        ),
        select(
            ModelingRuleVersion.id,
            ModelingRuleVersion.version,
            ModelingRuleVersion.pipeline_id,
            ModelingRuleVersion.run_id,
            ModelingRuleVersion.created_at,
            ModelingRuleVersion.name,
            ModelingRuleVersion.algo,
            ModelingRuleVersion.description,
            ModelingRuleVersion.task,
            ModelingRuleVersion.servable,
            ModelingRuleVersion.archived_at,
            ModelingRuleVersion.folder_id,
        ),
    ).subquery()


class ModelVersionCrud:
    """训练模型与规则版本的统一数据访问。"""

    async def get(
        self, session: AsyncSession, entity_id: uuid.UUID
    ) -> ModelVersion | None:
        """按全局版本标识查找。Args: session, entity_id。"""
        trained = await session.get(ModelingModelVersion, entity_id)
        return trained or await session.get(ModelingRuleVersion, entity_id)

    async def get_for_deployment(
        self, session: AsyncSession, deployment: ModelingDeployment
    ) -> ModelVersion | None:
        """按部署指向的精确版本表查找模型或规则版本。

        Args: session, deployment。
        """
        if deployment.model_version_id is not None:
            return await session.get(
                ModelingModelVersion, deployment.model_version_id
            )
        if deployment.rule_version_id is not None:
            return await session.get(
                ModelingRuleVersion, deployment.rule_version_id
            )
        return None

    def add(self, session: AsyncSession, entity: ModelVersion) -> ModelVersion:
        """新增版本记录。Args: session, entity。"""
        session.add(entity)
        return entity

    async def delete(self, session: AsyncSession, entity: ModelVersion) -> None:
        """删除版本记录。Args: session, entity。"""
        await session.delete(entity)

    async def next_version(
        self, session: AsyncSession, pipeline_id: uuid.UUID
    ) -> int:
        """获取流水线的下一版本号。Args: session, pipeline_id。"""
        await session.execute(
            select(ModelingPipeline.id)
            .where(ModelingPipeline.id == pipeline_id)
            .with_for_update()
        )
        versions = identities_statement()
        rows = await session.execute(
            select(func.max(versions.c.version)).where(
                versions.c.pipeline_id == pipeline_id
            )
        )
        return int(rows.scalar_one() or 0) + 1

    async def get_by_run(
        self, session: AsyncSession, run_id: uuid.UUID
    ) -> ModelVersion | None:
        """查询指定运行发布的版本。Args: session, run_id。"""
        trained = await session.scalar(
            select(ModelingModelVersion).where(
                ModelingModelVersion.run_id == run_id
            )
        )
        if trained is not None:
            return trained
        return await session.scalar(
            select(ModelingRuleVersion).where(
                ModelingRuleVersion.run_id == run_id
            )
        )

    async def page(
        self,
        session: AsyncSession,
        *,
        pipeline_id: uuid.UUID | None,
        offset: int,
        limit: int,
    ) -> tuple[list[ModelVersion], int]:
        """分页查询版本列表与总数。

        Args: session, pipeline_id, offset, limit。
        """
        versions = identities_statement()
        selected = select(versions.c.id)
        if pipeline_id is not None:
            selected = selected.where(versions.c.pipeline_id == pipeline_id)
        total = await session.scalar(
            select(func.count()).select_from(selected.subquery())
        )
        found = await session.scalars(
            selected.order_by(versions.c.version.desc(), versions.c.id.desc())
            .offset(offset)
            .limit(limit)
        )
        identities = [uuid.UUID(str(item)) for item in found.all()]
        if not identities:
            return [], int(total or 0)
        trained = await session.scalars(
            select(ModelingModelVersion).where(
                ModelingModelVersion.id.in_(identities)
            )
        )
        rules = await session.scalars(
            select(ModelingRuleVersion).where(
                ModelingRuleVersion.id.in_(identities)
            )
        )
        by_id: dict[uuid.UUID, ModelVersion] = {
            item.id: item for item in (*trained.all(), *rules.all())
        }
        return [
            by_id[identity] for identity in identities if identity in by_id
        ], int(total or 0)

    async def published_run_ids(
        self, session: AsyncSession, pipeline_id: uuid.UUID | None
    ) -> frozenset[uuid.UUID]:
        """获取已发布版本的来源运行标识集合。Args: session, pipeline_id。"""
        versions = identities_statement()
        selected = select(versions.c.run_id)
        if pipeline_id is not None:
            selected = selected.where(versions.c.pipeline_id == pipeline_id)
        rows = await session.scalars(selected)
        return frozenset(uuid.UUID(str(item)) for item in rows.all())

    async def deployed_run_ids(
        self, session: AsyncSession, pipeline_id: uuid.UUID | None
    ) -> frozenset[uuid.UUID]:
        """获取正被部署引用的来源运行标识集合。Args: session, pipeline_id。"""
        versions = identities_statement()
        selected = select(versions.c.run_id).join(
            ModelingDeployment,
            or_(
                ModelingDeployment.model_version_id == versions.c.id,
                ModelingDeployment.rule_version_id == versions.c.id,
            ),
        )
        if pipeline_id is not None:
            selected = selected.where(versions.c.pipeline_id == pipeline_id)
        rows = await session.scalars(selected)
        return frozenset(uuid.UUID(str(item)) for item in rows.all())

    async def count_of_pipeline(
        self, session: AsyncSession, pipeline_id: uuid.UUID
    ) -> int:
        """统计流水线下的全部版本数量。Args: session, pipeline_id。"""
        versions = identities_statement()
        found = await session.scalar(
            select(func.count())
            .select_from(versions)
            .where(versions.c.pipeline_id == pipeline_id)
        )
        return int(found or 0)


model_version_crud = ModelVersionCrud()
