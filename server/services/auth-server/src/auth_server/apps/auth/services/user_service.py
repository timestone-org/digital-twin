"""提供用户的查询、创建、更新、启停、删除与密码重置管理能力。"""

import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import replace

from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import USER_GRANT, USER_MANAGE
from auth_server.apps.auth.crud import role_crud, user_crud
from auth_server.apps.auth.crud.user import DEFAULT_ORDER as USER_ORDER
from auth_server.apps.auth.crud.user import SORTABLE as USER_SORTABLE
from auth_server.apps.auth.models import User
from auth_server.apps.auth.schemas import (
    ResetPasswordIn,
    UserCreateIn,
    UserDetailOut,
    UserFilters,
    UserListItemOut,
    UserUpdateIn,
)
from auth_server.apps.auth.services import audit, guards
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.grant_service import lock_operator_for_write
from auth_server.apps.auth.services.identity import (
    Identity,
    Operation,
    count_super_admins,
    load_identity,
)
from auth_server.apps.auth.services.presenters import (
    to_user_detail,
    to_user_list_item,
)
from lib.db import DbErrorKind, classify_db_error
from lib.errors import Conflict, NotFound, ValidationFailed
from lib.utils.ids import uuid7
from lib.web import Page, PageParams

TARGET_TYPE = "user"  # 审计目标类型
SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


async def list_users(
    session: AsyncSession,
    *,
    filters: UserFilters,
    page: PageParams,
    sort: str | None,
) -> Page[UserListItemOut]:
    """分页查询用户列表及其直权数量。

    Args: session, filters, page, sort。
    """
    statement = user_crud.build_query(
        keyword=filters.q,
        is_active=filters.is_active,
        role_id=filters.role_id,
    )
    statement = user_crud.order_by_whitelist(
        statement, sort=sort, allowed=USER_SORTABLE, default=USER_ORDER
    )
    rows, total = await user_crud.list_page(
        session,
        statement=statement,
        offset=page.offset,
        limit=page.size,
    )
    counts = await user_crud.count_direct_permissions(
        session, [row.id for row in rows]
    )
    return Page[UserListItemOut](
        items=[
            to_user_list_item(row, direct_count=counts.get(row.id, 0))
            for row in rows
        ],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_user(session: AsyncSession, user_id: uuid.UUID) -> UserDetailOut:
    """查询指定用户详情。

    Args: session, user_id。
    """
    return to_user_detail(await _require_identity(session, user_id))


async def create_user_with_sessions(
    sessions: SessionFactory,
    operation: Operation,
    *,
    payload: UserCreateIn,
    hasher: BoundedHasher,
) -> UserDetailOut:
    """在独立会话中创建用户并完成密码散列。

    Args: sessions, operation, payload, hasher。
    """
    hashed_password = await hasher.hash(payload.password)
    async with sessions() as session:
        return await _persist_created_user(
            session,
            operation,
            payload=payload,
            hashed_password=hashed_password,
        )


async def create_user(
    session: AsyncSession,
    operation: Operation,
    *,
    payload: UserCreateIn,
    hasher: BoundedHasher,
) -> UserDetailOut:
    """创建用户并校验目标角色权限未超出操作者。

    Args: session, operation, payload, hasher。
    """
    hashed_password = await hasher.hash(payload.password)
    return await _persist_created_user(
        session,
        operation,
        payload=payload,
        hashed_password=hashed_password,
    )


async def _persist_created_user(
    session: AsyncSession,
    operation: Operation,
    *,
    payload: UserCreateIn,
    hashed_password: str,
) -> UserDetailOut:
    """校验授权后持久化新建用户并记录审计。

    Args: session, operation, payload, hashed_password。
    """
    operator = await lock_operator_for_write(
        session, operation.operator.user.id, USER_MANAGE, USER_GRANT
    )
    operation = replace(operation, operator=operator)
    role = await role_crud.get(session, payload.role_id)
    if role is None:
        raise NotFound("角色不存在")
    role_codes = await role_crud.codes_of(session, role.id)
    guards.assert_grantable(
        operator_codes=operator.codes,
        granted_codes=role_codes,
        is_super=operator.is_super,
    )
    user = User(
        username=payload.username,
        email=payload.email,
        hashed_password=hashed_password,
        full_name=payload.full_name,
        phone=payload.phone,
        is_active=payload.is_active,
        role_id=role.id,
    )
    await _insert(session, user)
    _audit(session, operation, audit.ACTION_USER_CREATED, user)
    return to_user_detail(await load_identity(session, user))


async def update_user(
    session: AsyncSession,
    operation: Operation,
    *,
    user_id: uuid.UUID,
    payload: UserUpdateIn,
) -> UserDetailOut:
    """更新指定用户的基础资料。

    Args: session, operation, user_id, payload。
    """
    target = await _require_identity(session, user_id)
    _assert_can_touch(operation, target, action="修改")
    changes = payload.model_dump(exclude_unset=True)
    before = _snapshot(target.user)
    user_crud.apply_changes(target.user, changes)
    await _flush(session)
    _audit(
        session,
        operation,
        audit.ACTION_USER_UPDATED,
        target.user,
        before,
    )
    return to_user_detail(await load_identity(session, target.user))


async def delete_user(
    session: AsyncSession,
    operation: Operation,
    *,
    user_id: uuid.UUID,
) -> None:
    """删除符合安全约束的目标用户。

    Args: session, operation, user_id。
    """
    target = await _require_identity(session, user_id)
    guards.assert_not_self(
        operator_id=operation.operator.user.id,
        target_id=user_id,
        action="执行删除",
    )
    _assert_can_touch(operation, target, action="删除")
    guards.assert_not_last_super_admin(
        is_target_super=target.is_active_super,
        super_admin_count=await count_super_admins(session),
        action="删除",
    )
    audit.record(
        session,
        audit.Entry(
            actor=operation.operator.user,
            action=audit.ACTION_USER_DELETED,
            target_type=TARGET_TYPE,
            target_id=str(target.user.id),
            change=audit.Change(before=_snapshot(target.user)),
            source_ip=operation.source_ip,
        ),
    )
    await user_crud.delete(session, target.user)


async def set_active(
    session: AsyncSession,
    operation: Operation,
    *,
    user_id: uuid.UUID,
    is_active: bool,
) -> UserDetailOut:
    """启用或停用指定用户账号。

    Args: session, operation, user_id, is_active。
    """
    target = await _require_identity(session, user_id)
    action = "启用" if is_active else "停用"
    _assert_can_touch(operation, target, action=action)
    if not is_active:
        guards.assert_not_self(
            operator_id=operation.operator.user.id,
            target_id=user_id,
            action="执行停用",
        )
        guards.assert_not_last_super_admin(
            is_target_super=target.is_active_super,
            super_admin_count=await count_super_admins(session),
            action="停用",
        )
    before = _snapshot(target.user)
    if target.user.is_active and not is_active:
        target.user.refresh_generation = uuid7()
    target.user.is_active = is_active
    await _flush(session)
    _audit(
        session,
        operation,
        (
            audit.ACTION_USER_ACTIVATED
            if is_active
            else audit.ACTION_USER_DEACTIVATED
        ),
        target.user,
        before,
    )
    return to_user_detail(await load_identity(session, target.user))


async def reset_password_with_sessions(
    sessions: SessionFactory,
    operation: Operation,
    *,
    user_id: uuid.UUID,
    payload: ResetPasswordIn,
    hasher: BoundedHasher,
) -> None:
    """在独立会话中重置指定用户密码。

    Args: sessions, operation, user_id, payload, hasher。
    """
    hashed_password = await hasher.hash(payload.new_password)
    async with sessions() as session:
        await _persist_password_reset(
            session,
            operation,
            user_id=user_id,
            hashed_password=hashed_password,
        )


async def reset_password(
    session: AsyncSession,
    operation: Operation,
    *,
    user_id: uuid.UUID,
    payload: ResetPasswordIn,
    hasher: BoundedHasher,
) -> None:
    """由管理员重置目标用户密码。

    Args: session, operation, user_id, payload, hasher。
    """
    hashed_password = await hasher.hash(payload.new_password)
    await _persist_password_reset(
        session,
        operation,
        user_id=user_id,
        hashed_password=hashed_password,
    )


async def _persist_password_reset(
    session: AsyncSession,
    operation: Operation,
    *,
    user_id: uuid.UUID,
    hashed_password: str,
) -> None:
    """校验授权后更新目标用户密码并记录审计。

    Args: session, operation, user_id, hashed_password。
    """
    operator = await lock_operator_for_write(
        session, operation.operator.user.id, USER_MANAGE
    )
    operation = replace(operation, operator=operator)
    target = await _require_identity(session, user_id)
    _assert_can_touch(operation, target, action="重置密码")
    changed = await user_crud.rotate_password(
        session,
        target.user,
        hashed_password,
    )
    if not changed:
        raise Conflict("账号密码已被其他请求更新，请重新确认")
    _audit(session, operation, audit.ACTION_PASSWORD_RESET, target.user)


async def _require_identity(
    session: AsyncSession, user_id: uuid.UUID
) -> Identity:
    """按用户 ID 加载身份视图，不存在时报错。

    Args: session, user_id。
    """
    user = await user_crud.get_with_role(session, user_id)
    if user is None:
        raise NotFound("用户不存在")
    return await load_identity(session, user)


def _assert_can_touch(
    operation: Operation, target: Identity, *, action: str
) -> None:
    """校验目标账号权限不高于操作者。

    Args: operation, target, action。
    """
    guards.assert_target_not_higher(
        operator_codes=operation.operator.codes,
        target_codes=target.codes,
        is_super=operation.operator.is_super,
        action=action,
    )


def _snapshot(user: User) -> dict[str, object]:
    """生成用户基础字段的审计快照。

    Args: user。
    """
    return {
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "phone": user.phone,
        "is_active": user.is_active,
        "role_id": str(user.role_id),
    }


def _audit(
    session: AsyncSession,
    operation: Operation,
    action: str,
    user: User,
    before: dict[str, object] | None = None,
) -> None:
    """记录用户管理操作的审计日志。

    Args: session, operation, action, user, before。
    """
    audit.record(
        session,
        audit.Entry(
            actor=operation.operator.user,
            action=action,
            target_type=TARGET_TYPE,
            target_id=str(user.id),
            change=audit.Change(before=before, after=_snapshot(user)),
            source_ip=operation.source_ip,
        ),
    )


async def _insert(session: AsyncSession, user: User) -> None:
    """将新用户实体加入会话并刷新。

    Args: session, user。
    """
    session.add(user)
    await _flush(session)


async def _flush(session: AsyncSession) -> None:
    """刷新会话并将数据库完整性与检查约束冲突转换为业务错误。

    Args: session。
    """
    try:
        await session.flush()
    except DBAPIError as error:
        kind = classify_db_error(error).kind
        if kind == DbErrorKind.FK_VIOLATION or _is_foreign_key_violation(error):
            raise NotFound("角色不存在") from error
        if kind == DbErrorKind.CHECK_VIOLATION:
            raise ValidationFailed("用户字段不符合约束要求") from error
        if kind == DbErrorKind.UNIQUE_VIOLATION or isinstance(
            error, IntegrityError
        ):
            raise Conflict("用户名或邮箱已被占用") from error
        raise


def _is_foreign_key_violation(error: DBAPIError) -> bool:
    """判断数据库错误是否由外键约束违反引起。

    Args: error。
    """
    if classify_db_error(error).kind == DbErrorKind.FK_VIOLATION:
        return True
    return "foreign key" in str(error.orig or error).lower()
