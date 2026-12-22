"""提供台账定义的数据访问能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    CrudBase,
    RowLockMode,
    dialect_name_of,
    ilike_ci,
    lock_rows,
)
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable

AGGREGATE_MODE = "aggregate"  # 周期聚合采集模式标识

SORTABLE = {  # 列表允许排序的字段映射
    "code": DatasetTable.code,
    "name": DatasetTable.name,
    "created_at": DatasetTable.created_at,
}
# 台账默认排序规则
DEFAULT_ORDER = (DatasetTable.code.asc(), DatasetTable.id.asc())

# 模糊匹配通配符转义表
_LIKE_SPECIALS = str.maketrans({"\\": r"\\", "%": r"\%", "_": r"\_"})
LIKE_ESCAPE = "\\"  # 模糊匹配转义字符


def contains_pattern(keyword: str) -> str:
    """将关键字转换为按字面量匹配的模糊查询模式。

    Args: keyword。
    """
    return f"%{keyword.translate(_LIKE_SPECIALS)}%"


class TableCrud(CrudBase[DatasetTable]):
    """管理台账定义的数据访问。"""

    def __init__(self) -> None:
        """初始化台账定义数据访问实例。"""
        super().__init__(DatasetTable)

    async def lock_for_collection(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> DatasetTable | None:
        """锁定台账定义以便结算采集时间桶。Args: session, table_id。"""
        return await session.get(DatasetTable, table_id, with_for_update=True)

    async def get_by_code(
        self, session: AsyncSession, code: str
    ) -> DatasetTable | None:
        """按台账编码获取台账定义。

        Args: session, code。
        """
        rows = await session.execute(
            select(DatasetTable).where(DatasetTable.code == code)
        )
        return rows.scalars().first()

    async def get_by_codes(
        self, session: AsyncSession, codes: Sequence[str]
    ) -> list[DatasetTable]:
        """按台账编码集合批量获取台账定义。

        Args: session, codes。
        """
        unique = sorted(set(codes))
        if not unique:
            return []
        rows = await session.execute(
            select(DatasetTable)
            .where(DatasetTable.code.in_(unique))
            .order_by(*DEFAULT_ORDER)
        )
        return list(rows.scalars().all())

    async def get_locked(
        self, session: AsyncSession, table_id: uuid.UUID, *, is_deleting: bool
    ) -> DatasetTable | None:
        """按删除或写入语义锁定并获取台账定义。

        Args: session, table_id, is_deleting。
        """
        statement = select(DatasetTable).where(DatasetTable.id == table_id)
        mode = RowLockMode.EXCLUSIVE if is_deleting else RowLockMode.KEY_SHARED
        return await session.scalar(
            lock_rows(
                statement, mode=mode, dialect_name=dialect_name_of(session)
            )
        )

    async def lock_reference_codes(
        self, session: AsyncSession, codes: set[str]
    ) -> set[str]:
        """锁定公式引用的台账并返回仍存在的编码集合。

        Args: session, codes。
        """
        statement = (
            select(DatasetTable.code)
            .where(DatasetTable.code.in_(codes))
            .order_by(DatasetTable.code)
        )
        rows = await session.scalars(
            lock_rows(
                statement,
                mode=RowLockMode.KEY_SHARED,
                dialect_name=dialect_name_of(session),
            )
        )
        return set(rows)

    async def aggregating_ids(self, session: AsyncSession) -> list[uuid.UUID]:
        """按默认顺序获取启用中的周期聚合台账标识列表。

        Args: session。
        """
        rows = await session.execute(
            select(DatasetTable.id)
            .where(
                DatasetTable.collect_mode == AGGREGATE_MODE,
                DatasetTable.is_enabled.is_(True),
            )
            .order_by(*DEFAULT_ORDER)
        )
        return list(rows.scalars().all())

    async def with_retention(
        self, session: AsyncSession
    ) -> list[tuple[uuid.UUID, str, int | None]]:
        """按编码升序获取配置了保留期的台账标识、编码与保留天数。

        Args: session。
        """
        rows = await session.execute(
            select(
                DatasetTable.id,
                DatasetTable.code,
                DatasetTable.retention_days,
            )
            .where(
                DatasetTable.retention_days.is_not(None),
                DatasetTable.retention_days > 0,
            )
            .order_by(DatasetTable.code.asc(), DatasetTable.id.asc())
        )
        return [(row.id, row.code, row.retention_days) for row in rows.all()]

    async def list_all(self, session: AsyncSession) -> list[DatasetTable]:
        """按默认顺序获取全部台账定义。

        Args: session。
        """
        rows = await session.execute(
            select(DatasetTable).order_by(*DEFAULT_ORDER)
        )
        return list(rows.scalars().all())

    async def all_codes(self, session: AsyncSession) -> frozenset[str]:
        """获取全部台账编码集合。

        Args: session。
        """
        rows = await session.execute(select(DatasetTable.code))
        return frozenset(rows.scalars().all())

    async def code_to_id(self, session: AsyncSession) -> dict[str, uuid.UUID]:
        """获取全部台账的编码到标识映射。

        Args: session。
        """
        rows = await session.execute(select(DatasetTable.code, DatasetTable.id))
        return {row.code: row.id for row in rows.all()}

    async def column_counts(
        self, session: AsyncSession, table_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量统计各台账的列数量。

        Args: session, table_ids。
        """
        if not table_ids:
            return {}
        rows = await session.execute(
            select(DatasetColumn.table_id, func.count())
            .where(DatasetColumn.table_id.in_(table_ids))
            .group_by(DatasetColumn.table_id)
        )
        counts = dict.fromkeys(table_ids, 0)
        for table_id, total in rows.all():
            counts[table_id] = int(total)
        return counts

    @staticmethod
    def build_query(*, keyword: str | None) -> Select[tuple[DatasetTable]]:
        """按关键字构造台账列表查询。

        Args: keyword。
        """
        statement = select(DatasetTable)
        if keyword:
            pattern = contains_pattern(keyword)
            statement = statement.where(
                ilike_ci(DatasetTable.name, pattern, escape=LIKE_ESCAPE)
                | ilike_ci(DatasetTable.code, pattern, escape=LIKE_ESCAPE)
            )
        return statement


table_crud = TableCrud()
