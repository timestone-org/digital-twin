"""提供用户账号及有效权限的数据访问能力。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Select, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload
from sqlalchemy.orm.attributes import (
    InstrumentedAttribute,
    set_committed_value,
)
from sqlalchemy.sql import ColumnElement

from auth_server.apps.auth.models import (
    Permission,
    RolePermission,
    User,
    UserPermission,
)
from lib.db import (
    LIKE_ESCAPE,
    CrudBase,
    dialect_name_of,
    escape_like,
    update_matching,
)
from lib.utils.ids import uuid7

SORTABLE = {  # 可排序字段
    "username": User.username,
    "created_at": User.created_at,
    "last_login_at": User.last_login_at,
}
DEFAULT_ORDER = (User.created_at.desc(), User.id.desc())  # 默认排序规则


@dataclass(frozen=True)
class EffectivePermissions:
    """表示用户的有效权限来源拆分及内置权限基准集合。"""

    role_codes: frozenset[str]
    direct_codes: frozenset[str]
    builtin_codes: frozenset[str]  # 全权判定基准码集

    @property
    def all_codes(self) -> frozenset[str]:
        """返回角色权限与直授权限的合并码集。"""
        return self.role_codes | self.direct_codes


@dataclass(frozen=True)
class LoginCredentials:
    """表示口令核验所需的账号凭据快照。"""

    user_id: uuid.UUID
    hashed_password: str
    refresh_generation: uuid.UUID | None
    is_active: bool

    @classmethod
    def from_user(cls, user: User) -> "LoginCredentials":
        """从用户记录提取当前凭据快照。Args: user。"""
        return cls(
            user.id,
            user.hashed_password,
            user.refresh_generation,
            user.is_active,
        )


class UserCrud(CrudBase[User]):
    """管理用户账号数据访问。"""

    def __init__(self) -> None:
        """初始化用户账号数据访问对象。"""
        super().__init__(User)

    async def get_with_role(
        self,
        session: AsyncSession,
        user_id: uuid.UUID,
        *,
        should_refresh: bool = False,
    ) -> User | None:
        """按主键查询用户记录并加载其关联角色。

        Args: session, user_id, should_refresh。
        """
        result = await session.execute(
            select(User)
            .options(joinedload(User.role))
            .where(User.id == user_id)
            .execution_options(populate_existing=should_refresh)
        )
        return result.scalars().one_or_none()

    async def rotate_password(
        self, session: AsyncSession, user: User, replacement: str
    ) -> bool:
        """更新用户密码并使既有刷新会话失效。

        Args: session, user, replacement。
        """
        generation = uuid7()
        updated = await update_matching(
            session,
            User,
            (
                User.id == user.id,
                User.hashed_password == user.hashed_password,
            ),
            {
                "hashed_password": replacement,
                "refresh_generation": generation,
            },
        )
        if updated > 0:
            set_committed_value(user, "hashed_password", replacement)
            set_committed_value(user, "refresh_generation", generation)
            return True
        return False

    async def record_verified_login(
        self,
        session: AsyncSession,
        credentials: LoginCredentials,
        at: datetime,
        upgraded_hash: str | None,
    ) -> User | None:
        """记录通过核验的登录时间并按需更新口令摘要。

        Args: session, credentials, at, upgraded_hash。
        """
        conditions = (
            User.id == credentials.user_id,
            User.is_active.is_(True),
            User.hashed_password == credentials.hashed_password,
            User.refresh_generation.is_not_distinct_from(
                credentials.refresh_generation
            ),
        )
        values: dict[str, object] = {"last_login_at": at}
        if upgraded_hash is not None:
            values["hashed_password"] = upgraded_hash
        if dialect_name_of(session) == "postgresql":
            statement = update(User).where(*conditions).values(**values)
            return await session.scalar(
                statement.returning(User).execution_options(
                    populate_existing=True
                )
            )
        updated = await update_matching(session, User, conditions, values)
        if updated == 0:
            return None
        return await session.scalar(
            select(User)
            .where(User.id == credentials.user_id)
            .execution_options(populate_existing=True)
        )

    async def get_by_login(
        self, session: AsyncSession, login: str
    ) -> User | None:
        """按用户名或邮箱忽略大小写查询用户。

        Args: session, login。
        """
        normalized = login.strip().lower()
        result = await session.execute(
            select(User)
            .options(selectinload(User.role))
            .where(
                or_(
                    func.lower(User.username) == normalized,
                    func.lower(User.email) == normalized,
                )
            )
        )
        return result.scalars().one_or_none()

    async def exists_username(
        self, session: AsyncSession, username: str
    ) -> bool:
        """判断用户名是否已被占用（忽略大小写）。

        Args: session, username。
        """
        return await self._exists(session, User.username, username)

    async def exists_email(self, session: AsyncSession, email: str) -> bool:
        """判断邮箱是否已被占用（忽略大小写）。

        Args: session, email。
        """
        return await self._exists(session, User.email, email)

    async def count_by_role(
        self, session: AsyncSession, role_id: uuid.UUID
    ) -> int:
        """统计指定角色下的用户数量。

        Args: session, role_id。
        """
        result = await session.execute(
            select(func.count())
            .select_from(User)
            .where(User.role_id == role_id)
        )
        return int(result.scalar_one())

    async def load_authorization(
        self, session: AsyncSession, user: User
    ) -> EffectivePermissions:
        """查询用户的角色权限码、直授权限码及内置权限码基准。

        Args: session, user。
        """
        result = await session.execute(
            _authorization_query(role_id=user.role_id, user_id=user.id)
        )
        return _split_codes(result.tuples().all())

    async def replace_direct_permissions(
        self,
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        permission_ids: frozenset[uuid.UUID],
    ) -> None:
        """全量替换指定用户的直授权限集合。

        Args: session, user_id, permission_ids。
        """
        existing = await session.execute(
            select(UserPermission).where(UserPermission.user_id == user_id)
        )
        for row in existing.scalars().all():
            await session.delete(row)
        await session.flush()
        for permission_id in sorted(permission_ids):
            session.add(
                UserPermission(user_id=user_id, permission_id=permission_id)
            )

    @staticmethod
    async def count_direct_permissions(
        session: AsyncSession, user_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量统计指定用户的直授权限条数。

        Args: session, user_ids。
        """
        if not user_ids:
            return {}
        result = await session.execute(
            select(UserPermission.user_id, func.count())
            .where(UserPermission.user_id.in_(user_ids))
            .group_by(UserPermission.user_id)
        )
        return {user_id: int(total) for user_id, total in result.all()}

    @staticmethod
    def build_query(
        *,
        keyword: str | None,
        is_active: bool | None,
        role_id: uuid.UUID | None,
    ) -> Select[tuple[User]]:
        """按筛选条件构造用户列表查询。

        Args: keyword, is_active, role_id。
        """
        statement = select(User).options(selectinload(User.role))
        if keyword:
            parsed_id = _try_parse_uuid(keyword)
            if parsed_id is not None:
                statement = statement.where(User.id == parsed_id)
            else:
                pattern = f"%{escape_like(keyword.lower())}%"
                predicates: list[ColumnElement[bool]] = [
                    func.lower(User.username).like(pattern, escape=LIKE_ESCAPE),
                    func.lower(User.email).like(pattern, escape=LIKE_ESCAPE),
                    func.lower(func.coalesce(User.full_name, "")).like(
                        pattern, escape=LIKE_ESCAPE
                    ),
                ]
                statement = statement.where(or_(*predicates))
        if is_active is not None:
            statement = statement.where(User.is_active.is_(is_active))
        if role_id is not None:
            statement = statement.where(User.role_id == role_id)
        return statement

    @staticmethod
    async def _exists(
        session: AsyncSession,
        column: InstrumentedAttribute[str],
        value: str,
    ) -> bool:
        """判断指定文本列是否存在忽略大小写匹配的用户记录。

        Args: session, column, value。
        """
        result = await session.execute(
            select(func.count())
            .select_from(User)
            .where(func.lower(column) == value.strip().lower())
        )
        return int(result.scalar_one()) > 0


def _try_parse_uuid(raw: str) -> uuid.UUID | None:
    """尝试将关键词解析为 UUID，非法格式返回空。Args: raw。"""
    try:
        return uuid.UUID(raw.strip())
    except ValueError:
        return None


def _authorization_query(
    *, role_id: uuid.UUID, user_id: uuid.UUID
) -> Select[tuple[str, bool, bool, bool]]:
    """构造查询角色权限、直授权限及内置权限来源的语句。

    Args: role_id, user_id。
    """
    return (
        select(
            Permission.code,
            Permission.is_builtin,
            RolePermission.role_id.is_not(None).label("by_role"),
            UserPermission.user_id.is_not(None).label("by_user"),
        )
        .outerjoin(
            RolePermission,
            (RolePermission.permission_id == Permission.id)
            & (RolePermission.role_id == role_id),
        )
        .outerjoin(
            UserPermission,
            (UserPermission.permission_id == Permission.id)
            & (UserPermission.user_id == user_id),
        )
        .where(
            Permission.is_builtin.is_(True)
            | RolePermission.role_id.is_not(None)
            | UserPermission.user_id.is_not(None)
        )
    )


def _split_codes(
    rows: Sequence[tuple[str, bool, bool, bool]],
) -> EffectivePermissions:
    """将带来源标记的权限查询结果拆分为有效权限集合。

    Args: rows。
    """
    role_codes: set[str] = set()
    direct_codes: set[str] = set()
    builtin_codes: set[str] = set()
    for code, is_builtin, by_role, by_user in rows:
        if by_role:
            role_codes.add(code)
        if by_user:
            direct_codes.add(code)
        if is_builtin:
            builtin_codes.add(code)
    return EffectivePermissions(
        role_codes=frozenset(role_codes),
        direct_codes=frozenset(direct_codes),
        builtin_codes=frozenset(builtin_codes),
    )


user_crud = UserCrud()
