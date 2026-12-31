"""提供角色及其权限关联的数据访问能力。"""

import uuid

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.models import (
    Permission,
    Role,
    RolePermission,
    User,
)
from lib.db import LIKE_ESCAPE, CrudBase, escape_like

SORTABLE = {"name": Role.name, "created_at": Role.created_at}  # 可排序字段
DEFAULT_ORDER = (Role.name.asc(),)  # 默认排序规则


class RoleCrud(CrudBase[Role]):
    """管理角色数据访问。"""

    def __init__(self) -> None:
        """初始化角色数据访问对象。"""
        super().__init__(Role)

    async def get_by_name(
        self, session: AsyncSession, name: str
    ) -> Role | None:
        """按角色名查询角色记录。

        Args: session, name。
        """
        result = await session.execute(select(Role).where(Role.name == name))
        return result.scalars().one_or_none()

    async def codes_of(
        self, session: AsyncSession, role_id: uuid.UUID
    ) -> frozenset[str]:
        """查询指定角色持有的权限码集合。

        Args: session, role_id。
        """
        result = await session.execute(
            select(Permission.code)
            .join(
                RolePermission,
                RolePermission.permission_id == Permission.id,
            )
            .where(RolePermission.role_id == role_id)
        )
        return frozenset(result.scalars().all())

    async def codes_by_role(
        self, session: AsyncSession, role_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, frozenset[str]]:
        """批量查询多个角色各自持有的权限码集合。

        Args: session, role_ids。
        """
        if not role_ids:
            return {}
        rows = await session.execute(
            select(RolePermission.role_id, Permission.code)
            .join(Permission, Permission.id == RolePermission.permission_id)
            .where(RolePermission.role_id.in_(role_ids))
        )
        buckets: dict[uuid.UUID, set[str]] = {
            role_id: set() for role_id in role_ids
        }
        for role_id, code in rows.all():
            buckets[role_id].add(code)
        return {role_id: frozenset(codes) for role_id, codes in buckets.items()}

    async def user_counts(
        self, session: AsyncSession, role_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量统计多个角色下的用户数量。

        Args: session, role_ids。
        """
        if not role_ids:
            return {}
        rows = await session.execute(
            select(User.role_id, func.count())
            .where(User.role_id.in_(role_ids))
            .group_by(User.role_id)
        )
        counts = dict.fromkeys(role_ids, 0)
        for role_id, total in rows.all():
            counts[role_id] = int(total)
        return counts

    async def replace_permissions(
        self,
        session: AsyncSession,
        *,
        role_id: uuid.UUID,
        permission_ids: frozenset[uuid.UUID],
    ) -> None:
        """全量替换指定角色的权限关联。

        Args: session, role_id, permission_ids。
        """
        existing = await session.execute(
            select(RolePermission).where(RolePermission.role_id == role_id)
        )
        for row in existing.scalars().all():
            await session.delete(row)
        await session.flush()
        for permission_id in sorted(permission_ids):
            session.add(
                RolePermission(role_id=role_id, permission_id=permission_id)
            )

    @staticmethod
    def build_query(*, keyword: str | None) -> Select[tuple[Role]]:
        """按关键字构造角色列表查询。

        Args: keyword。
        """
        statement = select(Role)
        if keyword:
            pattern = f"%{escape_like(keyword.lower())}%"
            statement = statement.where(
                func.lower(Role.name).like(pattern, escape=LIKE_ESCAPE)
            )
        return statement


role_crud = RoleCrud()
