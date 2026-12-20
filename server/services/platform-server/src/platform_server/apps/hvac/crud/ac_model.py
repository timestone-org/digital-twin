"""提供空调模型、工件与折外预测的数据访问能力。"""

import uuid
from collections.abc import Collection, Sequence

from sqlalchemy import Select, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelArtifact,
    AcModelPrediction,
)


class AcModelCrud(CrudBase[AcModel]):
    """提供空调模型记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化空调模型数据访问对象。"""
        super().__init__(AcModel)

    async def get_by_name(
        self, session: AsyncSession, *, room_id: uuid.UUID, name: str
    ) -> AcModel | None:
        """按房间与名称查询单个模型。

        Args: session, room_id, name。
        """
        result = await session.execute(
            select(AcModel)
            .where(AcModel.room_id == room_id)
            .where(AcModel.name == name)
        )
        return result.scalar_one_or_none()

    async def list_by_ids(
        self, session: AsyncSession, ids: Collection[uuid.UUID]
    ) -> list[AcModel]:
        """按标识集合批量查询模型。

        Args: session, ids。
        """
        if not ids:
            return []
        result = await session.execute(
            select(AcModel).where(AcModel.id.in_(set(ids)))
        )
        return list(result.scalars().all())

    async def lock(
        self, session: AsyncSession, model_id: uuid.UUID
    ) -> AcModel | None:
        """查询并锁定指定模型记录至当前事务结束。

        Args: session, model_id。
        """
        result = await session.execute(
            select(AcModel)
            .where(AcModel.id == model_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()


class AcModelArtifactCrud(CrudBase[AcModelArtifact]):
    """提供空调模型工件记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化模型工件数据访问对象。"""
        super().__init__(AcModelArtifact)

    async def put(
        self, session: AsyncSession, artifact: AcModelArtifact
    ) -> None:
        """覆盖保存指定模型的工件记录。

        Args: session, artifact。
        """
        found = await session.get(AcModelArtifact, artifact.model_id)
        if found is not None:
            await session.delete(found)
            await session.flush()
        session.add(artifact)
        await session.flush()


class AcModelPredictionCrud(CrudBase[AcModelPrediction]):
    """提供空调模型折外预测记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化模型折外预测数据访问对象。"""
        super().__init__(AcModelPrediction)

    async def replace_all(
        self,
        session: AsyncSession,
        *,
        model_id: uuid.UUID,
        rows: Sequence[AcModelPrediction],
    ) -> None:
        """整体替换指定模型的全部折外预测记录。

        Args: session, model_id, rows。
        """
        await session.execute(
            delete(AcModelPrediction).where(
                AcModelPrediction.model_id == model_id
            )
        )
        session.add_all(rows)
        await session.flush()

    async def page(
        self,
        session: AsyncSession,
        *,
        model_id: uuid.UUID,
        running_set: Sequence[str] | None,
        offset: int,
        limit: int,
    ) -> list[AcModelPrediction]:
        """按起始时刻倒序分页查询模型的折外预测记录。

        Args: session, model_id, running_set, offset, limit。
        """
        statement: Select[tuple[AcModelPrediction]] = (
            select(AcModelPrediction)
            .where(AcModelPrediction.model_id == model_id)
            .order_by(AcModelPrediction.started_at.desc())
            .offset(offset)
            .limit(limit)
        )
        if running_set is not None:
            statement = statement.where(
                AcModelPrediction.running_set == sorted(running_set)
            )
        result = await session.execute(statement)
        return list(result.scalars().all())

    async def count_matching(
        self,
        session: AsyncSession,
        *,
        model_id: uuid.UUID,
        running_set: Sequence[str] | None,
    ) -> int:
        """统计指定模型及可选运行组合下的折外预测总数。

        Args: session, model_id, running_set。
        """
        statement = (
            select(func.count())
            .select_from(AcModelPrediction)
            .where(AcModelPrediction.model_id == model_id)
        )
        if running_set is not None:
            statement = statement.where(
                AcModelPrediction.running_set == sorted(running_set)
            )
        result = await session.execute(statement)
        return int(result.scalar_one())


ac_model_crud = AcModelCrud()
ac_model_artifact_crud = AcModelArtifactCrud()
ac_model_prediction_crud = AcModelPredictionCrud()
