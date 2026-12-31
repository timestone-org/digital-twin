"""流水线定义的数据访问。"""

import uuid
from collections.abc import Set

from sqlalchemy import Exists, Select, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from lib.db import CrudBase, dialect_name_of, ilike_ci, json_contains
from platform_server.apps.modeling.models import ModelingPipeline
from platform_server.apps.modeling.models.template import ModelingInstance
from platform_server.apps.modeling.operators.hvac_source import HVAC_SOURCES
from platform_server.apps.modeling.schemas.pipeline import PipelineListQuery

# 流水线列表的稳定默认排序。
DEFAULT_ORDER = (ModelingPipeline.code.asc(), ModelingPipeline.id.asc())
# 模糊搜索关键字中的通配符与转义符映射。
_LIKE_SPECIALS = str.maketrans({"\\": r"\\", "%": r"\%", "_": r"\_"})


class PipelineCrud(CrudBase[ModelingPipeline]):
    """流水线定义的数据访问。"""

    def __init__(self) -> None:
        """初始化流水线数据访问器。"""
        super().__init__(ModelingPipeline)

    async def lock(
        self, session: AsyncSession, identity: uuid.UUID
    ) -> ModelingPipeline | None:
        """读取并锁定指定流水线。Args: session, identity。"""
        return await session.get(
            ModelingPipeline,
            identity,
            with_for_update=True,
            populate_existing=True,
        )

    async def get_by_code(
        self, session: AsyncSession, code: str
    ) -> ModelingPipeline | None:
        """按编码查询流水线。Args: session, code。"""
        rows = await session.execute(
            select(ModelingPipeline).where(ModelingPipeline.code == code)
        )
        return rows.scalars().first()

    async def locked_locations(
        self, session: AsyncSession, ids: set[uuid.UUID]
    ) -> dict[uuid.UUID, uuid.UUID | None]:
        """锁定指定工作流并读取所属文件夹映射。Args: session, ids。"""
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
        """批量更新工作流所属文件夹。Args: session, ids, folder_id。"""
        await session.execute(
            update(ModelingPipeline)
            .where(ModelingPipeline.id.in_(ids))
            .values(folder_id=folder_id)
        )

    async def page(
        self, session: AsyncSession, query: PipelineListQuery
    ) -> tuple[list[ModelingPipeline], int]:
        """按条件筛选并分页查询工作流与总数。Args: session, query。"""
        statement = self._filtered(
            query, dialect_name=dialect_name_of(session)
        ).order_by(*DEFAULT_ORDER)
        return await self.list_page(
            session,
            statement=statement,
            offset=query.offset,
            limit=query.size,
        )

    @staticmethod
    def _filtered(
        query: PipelineListQuery, *, dialect_name: str = "postgresql"
    ) -> Select[tuple[ModelingPipeline]]:
        """按查询条件构建流水线筛选查询。Args: query, dialect_name。"""
        statement = select(ModelingPipeline)
        if not query.should_include_instances:
            statement = statement.where(~workflow_is_instance())
        if query.folder_id == "root":
            statement = statement.where(ModelingPipeline.folder_id.is_(None))
        elif query.folder_id is not None:
            statement = statement.where(
                ModelingPipeline.folder_id == query.folder_id
            )
        if (
            query.hvac_room_id is not None
            or query.hvac_startup_room_id is not None
        ):
            statement = statement.where(
                ~json_contains(
                    ModelingPipeline.graph_json,
                    [{"operator": "hvac_startup_model"}],
                    dialect_name=dialect_name,
                    path=("nodes",),
                )
            )
        if query.hvac_room_id is not None:
            statement = statement.where(
                _source_scope(
                    HVAC_SOURCES, query.hvac_room_id, dialect_name=dialect_name
                )
            )
        if query.hvac_startup_room_id is not None:
            statement = statement.where(
                _source_scope(
                    {"hvac_startup_source", "hvac_startup_events"},
                    query.hvac_startup_room_id,
                    dialect_name=dialect_name,
                )
            )
        if query.folder == "hvac":
            statement = statement.where(
                _source_scope(HVAC_SOURCES, dialect_name=dialect_name)
            )
        if not query.q:
            return statement
        pattern = f"%{query.q.translate(_LIKE_SPECIALS)}%"
        return statement.where(
            ilike_ci(ModelingPipeline.name, pattern, escape="\\")
            | ilike_ci(ModelingPipeline.code, pattern, escape="\\")
        )


def _source_scope(
    operators: Set[str],
    room_id: uuid.UUID | None = None,
    *,
    dialect_name: str = "postgresql",
) -> ColumnElement[bool]:
    """匹配工作流图内指定观测源及房间条件。

    Args: operators, room_id, dialect_name。
    """
    config = {} if room_id is None else {"config": {"room_id": str(room_id)}}
    return or_(
        *(
            json_contains(
                ModelingPipeline.graph_json,
                {"nodes": [{"operator": name, **config}]},
                dialect_name=dialect_name,
            )
            for name in sorted(operators)
        )
    )


def workflow_is_instance() -> Exists:
    """判断工作流是否属于模型实例。"""
    return (
        select(ModelingInstance.id)
        .where(ModelingInstance.id == ModelingPipeline.id)
        .exists()
    )


pipeline_crud = PipelineCrud()
