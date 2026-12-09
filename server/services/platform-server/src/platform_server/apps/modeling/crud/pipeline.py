"""流水线定义的数据访问。"""

import uuid

from sqlalchemy import Exists, Select, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.modeling.models import ModelingPipeline
from platform_server.apps.modeling.models.template import ModelingInstance
from platform_server.apps.modeling.operators.hvac_source import HVAC_SOURCES
from platform_server.apps.modeling.schemas.pipeline import PipelineListQuery

# ⚠ 排序写死：两次列出同一批流水线不保证同序的话，界面翻页会重复与漏行
DEFAULT_ORDER = (ModelingPipeline.code.asc(), ModelingPipeline.id.asc())
# LIKE 的两个通配符与转义符自身。不转义的话搜「50%」会退化成「列全部」，
# 而现象只是「搜索好像没生效」
_LIKE_SPECIALS = str.maketrans({"\\": r"\\", "%": r"\%", "_": r"\_"})


class PipelineCrud(CrudBase[ModelingPipeline]):
    """`modeling_pipelines` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(ModelingPipeline)

    async def lock(
        self, session: AsyncSession, identity: uuid.UUID
    ) -> ModelingPipeline | None:
        return await session.get(
            ModelingPipeline,
            identity,
            with_for_update=True,
            populate_existing=True,
        )

    async def get_by_code(
        self, session: AsyncSession, code: str
    ) -> ModelingPipeline | None:
        """按编码取一条。

        Args: session, code。
        """
        rows = await session.execute(
            select(ModelingPipeline).where(ModelingPipeline.code == code)
        )
        return rows.scalars().first()

    async def locked_locations(
        self, session: AsyncSession, ids: set[uuid.UUID]
    ) -> dict[uuid.UUID, uuid.UUID | None]:
        """锁定可整理的工作流并读取归类。Args: session, ids。"""
        query = (
            select(ModelingPipeline.id, ModelingPipeline.folder_id)
            .where(ModelingPipeline.id.in_(ids), ~workflow_is_instance())
            .order_by(ModelingPipeline.id)
            .with_for_update()
        )
        return {
            item.id: item.folder_id for item in await session.execute(query)
        }

    async def move(
        self,
        session: AsyncSession,
        ids: list[uuid.UUID],
        folder_id: uuid.UUID | None,
    ) -> None:
        """修改锁定工作流的文件夹。Args: session, ids, folder_id。"""
        await session.execute(
            update(ModelingPipeline)
            .where(ModelingPipeline.id.in_(ids))
            .values(folder_id=folder_id)
        )

    async def page(
        self, session: AsyncSession, query: PipelineListQuery
    ) -> tuple[list[ModelingPipeline], int]:
        """先筛选，再返回一页工作流与总数。Args: session, query。"""
        return await self.list_page(
            session,
            statement=self._filtered(query).order_by(*DEFAULT_ORDER),
            offset=query.offset,
            limit=query.size,
        )

    @staticmethod
    def _filtered(query: PipelineListQuery) -> Select[tuple[ModelingPipeline]]:
        statement = select(ModelingPipeline)
        if not query.should_include_instances:
            statement = statement.where(~workflow_is_instance())
        if query.folder_id == "root":
            statement = statement.where(ModelingPipeline.folder_id.is_(None))
        elif query.folder_id is not None:
            statement = statement.where(
                ModelingPipeline.folder_id == query.folder_id
            )
        if query.hvac_room_id is not None:
            statement = statement.where(
                or_(
                    *(
                        ModelingPipeline.graph_json.contains(
                            {
                                "nodes": [
                                    {
                                        "operator": source,
                                        "config": {
                                            "room_id": str(query.hvac_room_id)
                                        },
                                    }
                                ]
                            }
                        )
                        for source in sorted(HVAC_SOURCES)
                    )
                )
            )
        if query.hvac_startup_room_id is not None:
            statement = statement.where(
                ModelingPipeline.graph_json.contains(
                    {
                        "nodes": [
                            {
                                "operator": "hvac_startup_source",
                                "config": {
                                    "room_id": str(query.hvac_startup_room_id)
                                },
                            }
                        ]
                    }
                )
            )
        if query.folder == "hvac":
            statement = statement.where(
                or_(
                    *(
                        ModelingPipeline.graph_json.contains(
                            {"nodes": [{"operator": operator}]}
                        )
                        for operator in sorted(HVAC_SOURCES)
                    )
                )
            )
        if not query.q:
            return statement
        pattern = f"%{query.q.translate(_LIKE_SPECIALS)}%"
        return statement.where(
            ModelingPipeline.name.ilike(pattern, escape="\\")
            | ModelingPipeline.code.ilike(pattern, escape="\\")
        )


def workflow_is_instance() -> Exists:
    """历史实例与普通工作流共用身份。"""
    return (
        select(ModelingInstance.id)
        .where(ModelingInstance.id == ModelingPipeline.id)
        .exists()
    )


pipeline_crud = PipelineCrud()
