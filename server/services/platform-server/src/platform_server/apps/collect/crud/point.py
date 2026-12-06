"""点位数据访问。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from sqlalchemy import (
    ARRAY,
    Select,
    Uuid,
    any_,
    delete,
    func,
    literal,
    select,
    tuple_,
)
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.collect.models import CollectPoint

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Collection


SORTABLE = {
    "code": CollectPoint.code,
    "name": CollectPoint.name,
    "created_at": CollectPoint.created_at,
}
# ⚠ 写死排序：没有它，两次列出同一个数据源的点位不保证同序，Agent 就无法靠
# diff 判断自己这一步改了什么（ADR-0012 决策三同理）
DEFAULT_ORDER = (
    CollectPoint.source_id.asc(),
    CollectPoint.code.asc(),
    CollectPoint.id.asc(),
)

PointCursor = tuple[uuid.UUID, str, uuid.UUID]
# 全量计划点位游标的提取批大小
PLAN_PAGE_ROWS: Final[int] = 2000


@dataclass(frozen=True)
class PointLookup:
    """可组合的点位配置筛选条件。"""

    source_id: uuid.UUID | None = None
    keyword: str | None = None
    code: str | None = None


@dataclass(frozen=True)
class PlanPointRow:
    """构建采集计划所需的点位字段。"""

    source_id: uuid.UUID
    code: str
    address: str
    data_type: str
    sampling_interval_ms: int
    deadband: float
    archive_enabled: bool
    archive_max_interval_ms: int


@dataclass(frozen=True)
class PointCandidate:
    """状态筛选所需的点位身份与排序锚点。"""

    id: uuid.UUID
    source_id: uuid.UUID
    code: str

    @property
    def cursor(self) -> PointCursor:
        return self.source_id, self.code, self.id


class PointCrud(CrudBase[CollectPoint]):
    """`collect_points` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(CollectPoint)

    async def iter_for_plan(
        self, session: AsyncSession, *, source_ids: Collection[uuid.UUID]
    ) -> AsyncGenerator[PlanPointRow, None]:
        """按游标快照逐批读取所选源的计划字段。

        Args: session, source_ids。
        """
        if not source_ids:
            return
        selected = literal(list(source_ids), ARRAY(Uuid()))
        statement = (
            select(
                CollectPoint.source_id,
                CollectPoint.code,
                CollectPoint.address,
                CollectPoint.data_type,
                CollectPoint.sampling_interval_ms,
                CollectPoint.deadband,
                CollectPoint.archive_enabled,
                CollectPoint.archive_max_interval_ms,
            )
            .where(CollectPoint.source_id == any_(selected))
            .order_by(*DEFAULT_ORDER)
            .execution_options(yield_per=PLAN_PAGE_ROWS)
        )
        rows = (await session.stream(statement)).tuples()
        try:
            while page := await rows.fetchmany(PLAN_PAGE_ROWS):
                for row in page:
                    yield PlanPointRow(*row)
        finally:
            await rows.close()

    async def list_candidates(
        self,
        session: AsyncSession,
        *,
        lookup: PointLookup,
        after: PointCursor | None,
        limit: int,
    ) -> list[PointCandidate]:
        """按稳定锚点读取一批候选。

        Args: session, lookup, after, limit。
        """
        statement = self.build_query(lookup).with_only_columns(
            CollectPoint.id, CollectPoint.source_id, CollectPoint.code
        )
        if after is not None:
            statement = statement.where(
                tuple_(
                    CollectPoint.source_id, CollectPoint.code, CollectPoint.id
                )
                > after
            )
        rows = await session.execute(
            statement.order_by(*DEFAULT_ORDER).limit(limit)
        )
        return [
            PointCandidate(id=point_id, source_id=source_id, code=code)
            for point_id, source_id, code in rows.tuples()
        ]

    async def get_for_update(
        self, session: AsyncSession, point_id: uuid.UUID
    ) -> CollectPoint | None:
        """读取点位的最新配置并锁定该行。Args: session, point_id。"""
        return await session.get(
            CollectPoint, point_id, with_for_update=True, populate_existing=True
        )

    async def list_by_ids(
        self,
        session: AsyncSession,
        point_ids: Sequence[uuid.UUID],
        *,
        should_lock: bool = False,
    ) -> list[CollectPoint]:
        """按主键取这一批点位，顺序同列表面。

        Args: session, point_ids, should_lock。
        """
        if not point_ids:
            return []
        query = (
            select(CollectPoint)
            .where(CollectPoint.id.in_(list(point_ids)))
            .order_by(*DEFAULT_ORDER)
        )
        if should_lock:
            query = query.with_for_update().execution_options(
                populate_existing=True
            )
        rows = await session.scalars(query)
        return list(rows.all())

    async def delete_many(
        self, session: AsyncSession, point_ids: Sequence[uuid.UUID]
    ) -> None:
        """一条语句删掉这一批。

        ⚠ 不逐条 `session.delete`：那是 N 次往返，而这张表没有 ORM 关系要跟着
        级联，一条 `IN` 删完即可。
        Args: session, point_ids。
        """
        if not point_ids:
            return
        await session.execute(
            delete(CollectPoint).where(CollectPoint.id.in_(list(point_ids)))
        )

    async def taken_codes(
        self, session: AsyncSession, source_id: uuid.UUID, codes: Sequence[str]
    ) -> frozenset[str]:
        """这些编码里哪些已经被该数据源占了。

        Args: session, source_id, codes。
        """
        if not codes:
            return frozenset()
        rows = await session.execute(
            select(CollectPoint.code).where(
                CollectPoint.source_id == source_id,
                CollectPoint.code.in_(list(codes)),
            )
        )
        return frozenset(rows.scalars().all())

    async def list_by_codes(
        self,
        session: AsyncSession,
        source_id: uuid.UUID,
        codes: Sequence[str],
        *,
        should_lock: bool = False,
    ) -> list[CollectPoint]:
        """按源与编码读取点位，写入时锁定并重读。

        Args: session, source_id, codes, should_lock。
        """
        statement = (
            select(CollectPoint)
            .where(
                CollectPoint.source_id == source_id,
                CollectPoint.code.in_(list(codes)),
            )
            .order_by(CollectPoint.code)
        )
        if should_lock:
            statement = statement.with_for_update().execution_options(
                populate_existing=True
            )
        result = await session.execute(statement)
        return list(result.scalars().all())

    async def retention_days_of(
        self,
        session: AsyncSession,
        points: Sequence[tuple[uuid.UUID, str]],
    ) -> list[int | None]:
        """这几个点位各自的归档保留期天数，`None` 表示永久保留。

        ⚠ 点位表里查不到的那几个一行都不回：绑了一个不存在的点位与「那个点位
        永久保留」是两回事，硬凑一个 None 出来会让前者也被当成没有下界。
        Args: session, points（`(source_id, code)` 对）。
        """
        if not points:
            return []
        rows = await session.execute(
            select(CollectPoint.archive_retention_days).where(
                tuple_(CollectPoint.source_id, CollectPoint.code).in_(
                    list(points)
                )
            )
        )
        return list(rows.scalars().all())

    async def codes_of(
        self, session: AsyncSession, source_id: uuid.UUID, *, batch_size: int
    ) -> list[str]:
        """用分批游标读取一个数据源的全部点位编码，按编码升序。

        Args: session, source_id, batch_size。
        """
        if batch_size < 1:
            raise ValueError("点位读取批大小必须大于零")
        # ⚠ 一个 SELECT 游标的各批共享快照，点位增删不会让分页重复或漏行。
        rows = await session.stream(
            select(CollectPoint.code)
            .where(CollectPoint.source_id == source_id)
            .order_by(CollectPoint.code.asc(), CollectPoint.id.asc())
            .execution_options(yield_per=batch_size)
        )
        codes: list[str] = []
        try:
            async for batch in rows.scalars().partitions(batch_size):
                codes.extend(batch)
        finally:
            await rows.close()
        return codes

    async def lock_source_page(
        self,
        session: AsyncSession,
        source_id: uuid.UUID,
        after: uuid.UUID | None,
    ) -> list[CollectPoint]:
        """锁定待级联删除的点位一页。Args: session, source_id, after。"""
        query = select(CollectPoint).where(CollectPoint.source_id == source_id)
        if after is not None:
            query = query.where(CollectPoint.id > after)
        rows = await session.scalars(
            query.order_by(CollectPoint.id)
            .limit(500)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return list(rows.all())

    async def count_by_source(
        self, session: AsyncSession, source_id: uuid.UUID
    ) -> int:
        """一个数据源下有多少点位。

        Args: session, source_id。
        """
        rows = await session.execute(
            select(func.count())
            .select_from(CollectPoint)
            .where(CollectPoint.source_id == source_id)
        )
        return int(rows.scalar_one())

    @staticmethod
    def build_query(lookup: PointLookup) -> Select[tuple[CollectPoint]]:
        """按过滤条件构造列表查询。

        Args: lookup。
        """
        statement = select(CollectPoint)
        if lookup.source_id is not None:
            statement = statement.where(
                CollectPoint.source_id == lookup.source_id
            )
        if lookup.code is not None:
            statement = statement.where(CollectPoint.code == lookup.code)
        if lookup.keyword:
            statement = statement.where(
                CollectPoint.name.icontains(lookup.keyword, autoescape=True)
                | CollectPoint.code.icontains(lookup.keyword, autoescape=True)
            )
        return statement


point_crud = PointCrud()
