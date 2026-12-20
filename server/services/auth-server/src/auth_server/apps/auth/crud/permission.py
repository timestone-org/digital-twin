"""提供权限目录的数据访问与授权变更锁能力。"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.models import Permission
from lib.db import CrudBase

_AUTHORIZATION_MUTATION_LOCK = "auth:authorization-mutation"  # 授权变更锁键


class PermissionCrud(CrudBase[Permission]):
    """管理权限目录数据访问。"""

    def __init__(self) -> None:
        """初始化权限目录数据访问对象。"""
        super().__init__(Permission)

    async def try_lock_authorization(self, session: AsyncSession) -> bool:
        """尝试获取授权变更互斥锁。Args: session。"""
        locked = await session.scalar(
            select(
                func.pg_try_advisory_xact_lock(
                    func.hashtextextended(_AUTHORIZATION_MUTATION_LOCK, 0)
                )
            )
        )
        return locked is True

    async def list_all(self, session: AsyncSession) -> list[Permission]:
        """查询全部权限码记录。

        Args: session。
        """
        result = await session.execute(
            select(Permission).order_by(
                Permission.group_code.asc(),
                Permission.sort_order.asc(),
                Permission.code.asc(),
            )
        )
        return list(result.scalars().all())

    async def ids_by_codes(
        self, session: AsyncSession, codes: frozenset[str]
    ) -> dict[str, uuid.UUID]:
        """批量查询权限码与主键的映射关系。

        Args: session, codes。
        """
        if not codes:
            return {}
        rows = await session.execute(
            select(Permission.code, Permission.id).where(
                Permission.code.in_(codes)
            )
        )
        return {row.code: row.id for row in rows.all()}

    async def count_builtin(self, session: AsyncSession) -> int:
        """统计内置权限码总数。

        Args: session。
        """
        result = await session.execute(
            select(func.count())
            .select_from(Permission)
            .where(Permission.is_builtin.is_(True))
        )
        return int(result.scalar_one())


permission_crud = PermissionCrud()
