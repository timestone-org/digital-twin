"""提供账号身份视图装配与启用中全权账号统计能力。"""

import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass

from sqlalchemy import func, select, union
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import permission_crud, user_crud
from auth_server.apps.auth.models import (
    Permission,
    Role,
    RolePermission,
    User,
    UserPermission,
)
from auth_server.apps.auth.services.guards import is_super_admin
from lib.errors import InfraError, NotFound

SessionFactory = Callable[  # 异步数据库会话上下文工厂类型
    [], AbstractAsyncContextManager[AsyncSession]
]


@dataclass(frozen=True)
class Identity:
    """表示账号在某一时刻的完整授权视图。"""

    user: User
    role_codes: frozenset[str]
    direct_codes: frozenset[str]
    builtin_codes: frozenset[str]

    @property
    def codes(self) -> frozenset[str]:
        """返回账号的全部有效权限码集合。"""
        return self.role_codes | self.direct_codes

    @property
    def is_super(self) -> bool:
        """判断账号是否为全权账号。"""
        return is_super_admin(self.codes, self.builtin_codes)

    @property
    def is_active_super(self) -> bool:
        """判断账号是否为启用中的全权账号。"""
        return self.user.is_active and self.is_super

    def has_all(self, required: frozenset[str]) -> bool:
        """判断账号是否持有全部指定权限码。

        Args: required。
        """
        return required <= self.codes

    def has_any(self, required: frozenset[str]) -> bool:
        """判断账号是否持有任一指定权限码。

        Args: required。
        """
        return bool(required & self.codes)


@dataclass(frozen=True)
class Operation:
    """描述一次写操作的调用者身份与来源信息。"""

    operator: Identity
    source_ip: str | None = None

    @property
    def operator_id(self) -> uuid.UUID:
        """返回操作者账号标识。"""
        return self.operator.user.id


@dataclass(frozen=True)
class DetachedOperation:
    """描述尚未加载完整身份的分离式写操作发起者与来源信息。"""

    operator_id: uuid.UUID
    source_ip: str | None = None


@dataclass(frozen=True)
class ActiveUserCredentials:
    """表示启用中账号用于口令校验的最小凭据视图。"""

    user_id: uuid.UUID
    hashed_password: str


async def load_identity(session: AsyncSession, user: User) -> Identity:
    """基于已加载的用户对象装配身份视图。

    Args: session, user。
    """
    await _ensure_role_loaded(session, user)
    effective = await user_crud.load_authorization(session, user)
    return Identity(
        user=user,
        role_codes=effective.role_codes,
        direct_codes=effective.direct_codes,
        builtin_codes=effective.builtin_codes,
    )


async def _ensure_role_loaded(session: AsyncSession, user: User) -> None:
    """确保用户对象上的角色信息已加载。

    Args: session, user。
    """
    if getattr(user, "role", None) is not None:
        return
    role = await session.get(Role, user.role_id)
    if role is None:
        raise InfraError("用户的角色缺失", context={"user_id": str(user.id)})
    user.role = role


async def load_identity_by_id(
    session: AsyncSession, user_id: uuid.UUID
) -> Identity | None:
    """按用户 ID 装配身份视图，不存在时返回空值。

    Args: session, user_id。
    """
    user = await user_crud.get_with_role(session, user_id)
    if user is None:
        return None
    return await load_identity(session, user)


async def require_identity(
    session: AsyncSession, user_id: uuid.UUID
) -> Identity:
    """按用户 ID 加载身份视图，不存在时抛出未找到错误。

    Args: session, user_id。
    """
    identity = await load_identity_by_id(session, user_id)
    if identity is None:
        raise NotFound("用户不存在")
    return identity


async def count_super_admins(session: AsyncSession) -> int:
    """统计系统当前启用中的全权账号数量。

    Args: session。
    """
    builtin_total = await permission_crud.count_builtin(session)
    if builtin_total == 0:
        return 0
    from_role = select(User.id.label("user_id"), Permission.id.label("pid"))
    from_role = (
        from_role.join(RolePermission, RolePermission.role_id == User.role_id)
        .join(Permission, Permission.id == RolePermission.permission_id)
        .where(Permission.is_builtin.is_(True), User.is_active.is_(True))
    )
    from_direct = (
        select(
            UserPermission.user_id.label("user_id"),
            Permission.id.label("pid"),
        )
        .join(User, User.id == UserPermission.user_id)
        .join(Permission, Permission.id == UserPermission.permission_id)
        .where(Permission.is_builtin.is_(True), User.is_active.is_(True))
    )
    held = union(from_role, from_direct).subquery("held")
    full = (
        select(held.c.user_id)
        .group_by(held.c.user_id)
        .having(func.count() == builtin_total)
        .subquery("full")
    )
    result = await session.execute(select(func.count()).select_from(full))
    return int(result.scalar_one())
