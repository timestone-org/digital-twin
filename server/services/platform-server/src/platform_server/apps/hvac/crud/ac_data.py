"""提供空调数据源绑定与达标范围的数据访问能力。"""

import uuid

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.hvac.models import AcDataBinding, AcMetricLimit


class AcDataBindingCrud(CrudBase[AcDataBinding]):
    """提供空调数据源绑定记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化数据源绑定数据访问对象。"""
        super().__init__(AcDataBinding)

    async def list_by_ac_unit(
        self, session: AsyncSession, ac_unit_id: uuid.UUID
    ) -> list[AcDataBinding]:
        """按数据集名顺序查询指定空调的全部数据源绑定。

        Args: session, ac_unit_id。
        """
        result = await session.execute(
            select(AcDataBinding)
            .where(AcDataBinding.ac_unit_id == ac_unit_id)
            .order_by(AcDataBinding.dataset.asc())
        )
        return list(result.scalars().all())

    async def find(
        self, session: AsyncSession, ac_unit_id: uuid.UUID, dataset: str
    ) -> AcDataBinding | None:
        """查询指定空调与数据集对应的数据源绑定，不存在时返回 None。

        Args: session, ac_unit_id, dataset。
        """
        result = await session.execute(
            select(AcDataBinding).where(
                AcDataBinding.ac_unit_id == ac_unit_id,
                AcDataBinding.dataset == dataset,
            )
        )
        return result.scalar_one_or_none()

    async def delete_by_ac_unit(
        self, session: AsyncSession, ac_unit_id: uuid.UUID
    ) -> None:
        """删除指定空调的全部数据源绑定。

        Args: session, ac_unit_id。
        """
        await session.execute(
            delete(AcDataBinding).where(AcDataBinding.ac_unit_id == ac_unit_id)
        )


class AcMetricLimitCrud(CrudBase[AcMetricLimit]):
    """提供空调指标达标范围记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化指标达标范围数据访问对象。"""
        super().__init__(AcMetricLimit)

    async def list_by_ac_unit(
        self, session: AsyncSession, ac_unit_id: uuid.UUID
    ) -> list[AcMetricLimit]:
        """按指标名顺序查询指定空调的全部达标范围。

        Args: session, ac_unit_id。
        """
        result = await session.execute(
            select(AcMetricLimit)
            .where(AcMetricLimit.ac_unit_id == ac_unit_id)
            .order_by(AcMetricLimit.metric.asc())
        )
        return list(result.scalars().all())

    async def delete_by_ac_unit(
        self, session: AsyncSession, ac_unit_id: uuid.UUID
    ) -> None:
        """删除指定空调的全部达标范围。

        Args: session, ac_unit_id。
        """
        await session.execute(
            delete(AcMetricLimit).where(AcMetricLimit.ac_unit_id == ac_unit_id)
        )


ac_data_binding_crud = AcDataBindingCrud()
ac_metric_limit_crud = AcMetricLimitCrud()
