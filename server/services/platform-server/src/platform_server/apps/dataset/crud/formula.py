"""提供公式库条目的数据访问能力。"""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.dataset.crud.table import (
    LIKE_ESCAPE,
    contains_pattern,
)
from platform_server.apps.dataset.models import DatasetFormula

DEFAULT_ORDER = (  # 公式默认排序规则
    DatasetFormula.category.asc(),
    DatasetFormula.name.asc(),
    DatasetFormula.code.asc(),
)


class FormulaCrud(CrudBase[DatasetFormula]):
    """管理公式库条目的数据访问。"""

    def __init__(self) -> None:
        """初始化公式库数据访问实例。"""
        super().__init__(DatasetFormula)

    async def lock_definitions(
        self, session: AsyncSession, *, is_editing_library: bool
    ) -> None:
        """协调公式库变更与列定义校验之间的并发访问。

        Args: session, is_editing_library。
        """
        key = func.hashtextextended("platform.dataset.formula_definitions", 0)
        lock = (
            func.pg_advisory_xact_lock
            if is_editing_library
            else func.pg_advisory_xact_lock_shared
        )
        await session.execute(select(lock(key)))

    async def list_all(self, session: AsyncSession) -> list[DatasetFormula]:
        """按默认顺序获取全部公式条目，包含已停用项。

        Args: session。
        """
        rows = await session.execute(
            select(DatasetFormula).order_by(*DEFAULT_ORDER)
        )
        return list(rows.scalars().all())

    async def search(
        self,
        session: AsyncSession,
        *,
        keyword: str | None = None,
        category: str | None = None,
    ) -> list[DatasetFormula]:
        """按关键字与分类筛选公式条目。

        Args: session, keyword, category。
        """
        statement = select(DatasetFormula).order_by(*DEFAULT_ORDER)
        if category:
            statement = statement.where(DatasetFormula.category == category)
        if keyword:
            like = contains_pattern(keyword)
            statement = statement.where(
                DatasetFormula.code.ilike(like, escape=LIKE_ESCAPE)
                | DatasetFormula.name.ilike(like, escape=LIKE_ESCAPE)
            )
        rows = await session.execute(statement)
        return list(rows.scalars().all())

    async def get_by_code(
        self, session: AsyncSession, code: str
    ) -> DatasetFormula | None:
        """按公式标识获取单条公式条目。

        Args: session, code。
        """
        rows = await session.execute(
            select(DatasetFormula).where(DatasetFormula.code == code)
        )
        return rows.scalars().first()


formula_crud = FormulaCrud()
