"""提供台账列定义的数据访问能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import Text, cast, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB, JSONPATH
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from lib.db import CrudBase
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable

DEFAULT_ORDER = (  # 列默认排序规则
    DatasetColumn.order_index.asc(),
    DatasetColumn.key.asc(),
    DatasetColumn.id.asc(),
)


class ColumnCrud(CrudBase[DatasetColumn]):
    """管理台账列定义的数据访问。"""

    def __init__(self) -> None:
        """初始化列定义数据访问实例。"""
        super().__init__(DatasetColumn)

    async def list_by_table(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> list[DatasetColumn]:
        """按固定顺序获取指定台账的全部列定义。

        Args: session, table_id。
        """
        rows = await session.execute(
            select(DatasetColumn)
            .where(DatasetColumn.table_id == table_id)
            .order_by(*DEFAULT_ORDER)
        )
        return list(rows.scalars().all())

    async def list_by_tables(
        self, session: AsyncSession, table_ids: set[uuid.UUID]
    ) -> list[DatasetColumn]:
        """按固定顺序批量获取多张台账的列定义。Args: session, table_ids。"""
        rows = await session.scalars(
            select(DatasetColumn)
            .where(DatasetColumn.table_id.in_(table_ids))
            .order_by(DatasetColumn.table_id, *DEFAULT_ORDER)
        )
        return list(rows)

    async def keys_in_tables(
        self, session: AsyncSession, table_codes: set[str]
    ) -> set[tuple[str, str]]:
        """批量获取指定台账集合中已存在的列标识。Args: session, table_codes。"""
        rows = await session.execute(
            select(DatasetTable.code, DatasetColumn.key)
            .join(DatasetColumn, DatasetColumn.table_id == DatasetTable.id)
            .where(DatasetTable.code.in_(table_codes))
        )
        return set(rows.tuples())

    async def count_point_references(
        self, session: AsyncSession, node_keys: Sequence[str]
    ) -> dict[str, int]:
        """批量统计各点位键被台账列引用的次数。

        Args: session, node_keys。
        """
        if not node_keys:
            return {}
        stored_key = DatasetColumn.node_key
        identity = func.platform.dataset_point_identity(
            stored_key, type_=Text()
        )
        rows = await session.execute(
            select(identity, func.count())
            .where(
                stored_key.is_not(None),
                identity.in_(node_keys),
                DatasetColumn.source == "point",
            )
            .group_by(identity)
        )
        return dict(rows.tuples().all())

    async def get_for_update(
        self, session: AsyncSession, table_id: uuid.UUID, column_id: uuid.UUID
    ) -> DatasetColumn | None:
        """锁定并获取指定台账下的单个列定义。

        Args: session, table_id, column_id。
        """
        return await session.scalar(
            select(DatasetColumn)
            .where(
                DatasetColumn.id == column_id,
                DatasetColumn.table_id == table_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )

    async def get_by_key(
        self, session: AsyncSession, table_id: uuid.UUID, key: str
    ) -> DatasetColumn | None:
        """按台账标识与列键获取单个列定义。

        Args: session, table_id, key。
        """
        rows = await session.execute(
            select(DatasetColumn).where(
                DatasetColumn.table_id == table_id,
                DatasetColumn.key == key,
            )
        )
        return rows.scalars().first()

    async def next_order_index(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> int:
        """计算台账新增列的下一个排序序号。

        Args: session, table_id。
        """
        rows = await session.execute(
            select(func.max(DatasetColumn.order_index)).where(
                DatasetColumn.table_id == table_id
            )
        )
        highest = rows.scalar_one_or_none()
        return 0 if highest is None else int(highest) + 1

    async def dependents_of(
        self, session: AsyncSession, *, table_id: uuid.UUID, key: str
    ) -> list[DatasetColumn]:
        """获取同表内公式依赖指定列的其余列定义。

        Args: session, table_id, key。
        """
        rows = await session.execute(
            select(DatasetColumn)
            .where(
                DatasetColumn.table_id == table_id,
                DatasetColumn.key != key,
                DatasetColumn.formula_deps.contains({"referenced_keys": [key]}),
            )
            .order_by(*DEFAULT_ORDER)
        )
        return list(rows.scalars().all())

    async def external_dependents_of(
        self,
        session: AsyncSession,
        *,
        table: DatasetTable,
        key: str | None = None,
    ) -> list[tuple[DatasetColumn, DatasetTable]]:
        """获取跨表公式依赖指定台账或列的定义及所属台账。

        Args: session, table, key（省略时覆盖整张台账）。
        """
        rows = await session.execute(
            select(DatasetColumn, DatasetTable)
            .join(DatasetTable, DatasetTable.id == DatasetColumn.table_id)
            .where(
                DatasetColumn.table_id != table.id,
                _external_reference(table.code, key),
            )
            .order_by(DatasetTable.code.asc(), *DEFAULT_ORDER)
        )
        return [(column, owner) for column, owner in rows.tuples().all()]


def _external_reference(code: str, key: str | None) -> ColumnElement[bool]:
    """构造跨表列或整表引用的筛选条件。Args: code, key。"""
    deps = DatasetColumn.formula_deps
    if key is not None:
        qualified = f"{code}.{key}"
        return or_(
            deps.contains({"external": [{"table": code, "key": key}]}),
            deps.contains({"window": [{"key": qualified}]}),
            deps.contains({"whole": [{"key": qualified}]}),
        )
    prefix = cast({"prefix": f"{code}."}, JSONB)
    return or_(
        deps.contains({"external": [{"table": code}]}),
        func.jsonb_path_exists(
            deps,
            cast("$.window[*].key ? (@ starts with $prefix)", JSONPATH),
            prefix,
        ),
        func.jsonb_path_exists(
            deps,
            cast("$.whole[*].key ? (@ starts with $prefix)", JSONPATH),
            prefix,
        ),
    )


column_crud = ColumnCrud()
