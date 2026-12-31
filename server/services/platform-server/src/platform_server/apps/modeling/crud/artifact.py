"""模型版本产物的数据访问。"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.modeling.models import ModelingModelArtifact


class ModelArtifactCrud(CrudBase[ModelingModelArtifact]):
    """模型版本产物数据访问。"""

    def __init__(self) -> None:
        """初始化模型产物数据访问对象。"""
        super().__init__(ModelingModelArtifact)

    async def get_by_version(
        self, session: AsyncSession, version_id: uuid.UUID
    ) -> ModelingModelArtifact | None:
        """按版本获取模型产物，不存在时返回 None。

        Args: session, version_id。
        """
        rows = await session.execute(
            select(ModelingModelArtifact).where(
                ModelingModelArtifact.model_version_id == version_id
            )
        )
        return rows.scalars().first()


model_artifact_crud = ModelArtifactCrud()
