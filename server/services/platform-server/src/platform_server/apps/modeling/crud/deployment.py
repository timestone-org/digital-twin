"""部署、密钥与调用记录的数据访问。"""

import uuid
from datetime import UTC, date, datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase, count_where, dialect_name_of
from platform_server.apps.modeling.models import (
    ModelingApiKey,
    ModelingCallLog,
    ModelingDeployment,
    ModelingModelVersion,
    ModelingRuleVersion,
)

_FAILED_FROM = 400  # 失败状态码下限

DEPLOYMENT_ORDER = (  # 部署默认倒序
    ModelingDeployment.created_at.desc(),
    ModelingDeployment.id.desc(),
)
# 密钥默认倒序
KEY_ORDER = (ModelingApiKey.created_at.desc(), ModelingApiKey.id.desc())


class DeploymentCrud(CrudBase[ModelingDeployment]):
    """部署记录数据访问。"""

    def __init__(self) -> None:
        """初始化部署数据访问对象。"""
        super().__init__(ModelingDeployment)

    async def for_pipeline(
        self, session: AsyncSession, pipeline_id: uuid.UUID
    ) -> list[ModelingDeployment]:
        """查询工作流关联的最近部署。Args: session, pipeline_id。"""
        models = select(ModelingModelVersion.id).where(
            ModelingModelVersion.pipeline_id == pipeline_id
        )
        rules = select(ModelingRuleVersion.id).where(
            ModelingRuleVersion.pipeline_id == pipeline_id
        )
        rows = await session.scalars(
            select(ModelingDeployment)
            .where(
                ModelingDeployment.model_version_id.in_(models)
                | ModelingDeployment.rule_version_id.in_(rules)
            )
            .order_by(*DEPLOYMENT_ORDER)
            .limit(2)
        )
        return list(rows.all())

    async def get_for_update(
        self, session: AsyncSession, deployment_id: uuid.UUID
    ) -> ModelingDeployment | None:
        """锁定并获取最新部署记录。Args: session, deployment_id。"""
        return await session.get(
            ModelingDeployment,
            deployment_id,
            with_for_update=True,
            populate_existing=True,
        )

    async def get_by_code(
        self, session: AsyncSession, code: str
    ) -> ModelingDeployment | None:
        """按对外标识获取部署记录。Args: session, code。"""
        rows = await session.execute(
            select(ModelingDeployment).where(ModelingDeployment.code == code)
        )
        return rows.scalars().first()


class ApiKeyCrud(CrudBase[ModelingApiKey]):
    """部署密钥数据访问。"""

    def __init__(self) -> None:
        """初始化密钥数据访问对象。"""
        super().__init__(ModelingApiKey)

    async def list_by_deployment(
        self, session: AsyncSession, deployment_id: uuid.UUID
    ) -> list[ModelingApiKey]:
        """列出部署下的全部密钥。Args: session, deployment_id。"""
        rows = await session.execute(
            select(ModelingApiKey)
            .where(ModelingApiKey.deployment_id == deployment_id)
            .order_by(*KEY_ORDER)
        )
        return list(rows.scalars().all())


class CallLogCrud(CrudBase[ModelingCallLog]):
    """部署调用日志数据访问。"""

    def __init__(self) -> None:
        """初始化调用日志数据访问对象。"""
        super().__init__(ModelingCallLog)

    async def daily_counts(
        self,
        session: AsyncSession,
        deployment_id: uuid.UUID,
        since: datetime,
    ) -> list[tuple[datetime, int, int]]:
        """按 UTC 日期统计部署调用总量与失败量。

        Args: session, deployment_id, since。
        """
        day = (
            func.date_trunc("day", ModelingCallLog.created_at, "UTC")
            if dialect_name_of(session) == "postgresql"
            else func.date(ModelingCallLog.created_at)
        )
        rows = await session.execute(
            select(
                day.label("day"),
                func.count().label("total"),
                count_where(ModelingCallLog.status >= _FAILED_FROM).label(
                    "failed"
                ),
            )
            .where(ModelingCallLog.deployment_id == deployment_id)
            .where(ModelingCallLog.created_at >= since)
            .group_by(day)
            .order_by(day.desc())
        )
        return [
            (_normalize_utc_day(row.day), int(row.total), int(row.failed))
            for row in rows.all()
        ]


def _normalize_utc_day(day: datetime | date) -> datetime:
    """将日期或时间戳统一转换为当日 UTC 零点时间。Args: day。"""
    if isinstance(day, datetime):
        return day
    return datetime(day.year, day.month, day.day, tzinfo=UTC)


deployment_crud = DeploymentCrud()
api_key_crud = ApiKeyCrud()
call_log_crud = CallLogCrud()
