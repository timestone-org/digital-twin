"""提供 API 密钥实体的持久化查询与访问能力。"""

import uuid
from datetime import datetime

from sqlalchemy import Select, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.models import ApiKey
from lib.db import CrudBase, update_matching

DEFAULT_ORDER = (ApiKey.created_at.desc(), ApiKey.id.desc())  # 默认排序规则


class ApiKeyCrud(CrudBase[ApiKey]):
    """管理 API 密钥数据访问。"""

    def __init__(self) -> None:
        """初始化 API 密钥数据访问对象。"""
        super().__init__(ApiKey)

    @staticmethod
    async def get_by_prefix(
        session: AsyncSession, prefix: str
    ) -> ApiKey | None:
        """按明文前缀精确查询 API 密钥记录。

        Args: session, prefix。
        """
        result = await session.execute(
            select(ApiKey).where(ApiKey.prefix == prefix)
        )
        return result.scalars().one_or_none()

    @staticmethod
    async def touch_if_stale(
        session: AsyncSession,
        *,
        key_id: uuid.UUID,
        at: datetime,
        threshold: datetime,
    ) -> None:
        """在最近使用时间为空或早于阈值时原子更新最近使用时间。

        Args: session, key_id, at, threshold。
        """
        await update_matching(
            session,
            ApiKey,
            (
                ApiKey.id == key_id,
                or_(
                    ApiKey.last_used_at.is_(None),
                    ApiKey.last_used_at <= threshold,
                ),
            ),
            {"last_used_at": at},
        )

    @staticmethod
    def build_query(
        *, user_id: uuid.UUID | None, should_include_revoked: bool
    ) -> Select[tuple[ApiKey]]:
        """按筛选条件构造 API 密钥列表查询。

        Args: user_id, should_include_revoked。
        """
        statement = select(ApiKey)
        if user_id is not None:
            statement = statement.where(ApiKey.user_id == user_id)
        if not should_include_revoked:
            statement = statement.where(ApiKey.revoked_at.is_(None))
        return statement


api_key_crud = ApiKeyCrud()
