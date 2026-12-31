"""公式绑定的数据访问。"""

from dataclasses import dataclass

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelingModelVersion,
    ModelingPipeline,
)
from platform_server.apps.modeling.schemas.management import BindingListQuery

# 公式绑定默认排序
DEFAULT_ORDER = (ModelingBinding.fx_code.asc(), ModelingBinding.id.asc())


@dataclass(frozen=True)
class BindingRecord:
    """公式绑定及关联模型版本摘要。"""

    binding: ModelingBinding
    model_name: str
    model_version: int


class BindingCrud(CrudBase[ModelingBinding]):
    """公式绑定数据访问。"""

    def __init__(self) -> None:
        """初始化公式绑定数据访问对象。"""
        super().__init__(ModelingBinding)

    async def get_by_code(
        self, session: AsyncSession, fx_code: str
    ) -> ModelingBinding | None:
        """按公式标识获取绑定记录。Args: session, fx_code。"""
        rows = await session.execute(
            select(ModelingBinding).where(ModelingBinding.fx_code == fx_code)
        )
        return rows.scalars().first()

    async def list_by_codes(
        self, session: AsyncSession, fx_codes: tuple[str, ...]
    ) -> list[ModelingBinding]:
        """按公式标识批量获取绑定记录。Args: session, fx_codes。"""
        if not fx_codes:
            return []
        rows = await session.execute(
            select(ModelingBinding).where(ModelingBinding.fx_code.in_(fx_codes))
        )
        return list(rows.scalars().all())

    async def list_filtered(
        self, session: AsyncSession, query: BindingListQuery
    ) -> tuple[list[BindingRecord], int]:
        """按条件查询公式绑定及总数。Args: session, query。"""
        statement = _filtered(query.q)
        page = query.page_params
        total = 0
        if page is not None:
            total = int(
                await session.scalar(
                    select(func.count()).select_from(statement.subquery())
                )
                or 0
            )
            statement = (
                statement.order_by(
                    ModelingBinding.created_at.desc(), ModelingBinding.id.desc()
                )
                .offset(page.offset)
                .limit(page.size)
            )
        else:
            statement = statement.order_by(*DEFAULT_ORDER)
        rows = await session.execute(statement)
        return [BindingRecord(*row) for row in rows], total


def _filtered(keyword: str | None) -> Select[tuple[ModelingBinding, str, int]]:
    """构建公式绑定过滤查询。Args: keyword。"""
    statement = (
        select(
            ModelingBinding,
            ModelingModelVersion.name,
            ModelingModelVersion.version,
        )
        .join(
            ModelingModelVersion,
            ModelingBinding.model_version_id == ModelingModelVersion.id,
        )
        .join(
            ModelingPipeline,
            ModelingModelVersion.pipeline_id == ModelingPipeline.id,
        )
    )
    if keyword:
        statement = statement.where(
            ModelingBinding.fx_code.icontains(keyword, autoescape=True)
            | ModelingModelVersion.name.icontains(keyword, autoescape=True)
            | ModelingModelVersion.description.icontains(
                keyword, autoescape=True
            )
            | ModelingPipeline.name.icontains(keyword, autoescape=True)
            | ModelingPipeline.code.icontains(keyword, autoescape=True)
        )
    return statement


binding_crud = BindingCrud()
