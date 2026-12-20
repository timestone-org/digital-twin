"""提供角色改派、覆盖式直权设置与授权写入前校验能力。"""

import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import ROLE_MANAGE, USER_GRANT
from auth_server.apps.auth.crud import (
    permission_crud,
    role_crud,
    user_crud,
)
from auth_server.apps.auth.errors import (
    AccountDisabled,
    PermissionRequired,
    TokenInvalid,
)
from auth_server.apps.auth.schemas import (
    AssignRoleIn,
    SetPermissionsIn,
    UserDetailOut,
)
from auth_server.apps.auth.services import audit, guards
from auth_server.apps.auth.services.identity import (
    Identity,
    Operation,
    count_super_admins,
    load_identity,
)
from auth_server.apps.auth.services.presenters import to_user_detail
from lib.errors import Conflict, NotFound, ValidationFailed
from lib.errors.base import FieldError

TARGET_TYPE = "user"  # 审计目标类型

SELF_LOCK_GUARD_CODES = frozenset({USER_GRANT, ROLE_MANAGE})  # 自锁保护必需码


async def lock_operator_for_write(
    session: AsyncSession, user_id: uuid.UUID, *codes: str
) -> Identity:
    """锁定授权写入并重验操作者权限。Args: session, user_id, codes。"""
    if not await permission_crud.try_lock_authorization(session):
        raise Conflict("其他授权变更正在提交，请刷新后再操作")
    user = await user_crud.get_with_role(session, user_id, should_refresh=True)
    if user is None:
        raise TokenInvalid("令牌对应的账号不存在")
    if not user.is_active:
        raise AccountDisabled("账号已停用，请联系管理员")
    identity = await load_identity(session, user)
    if not identity.has_all(frozenset(codes)):
        raise PermissionRequired("没有该操作的权限")
    return identity


async def assign_role(
    session: AsyncSession,
    operation: Operation,
    *,
    user_id: uuid.UUID,
    payload: AssignRoleIn,
) -> UserDetailOut:
    """改派指定用户的角色并返回最新详情。

    Args: session, operation, user_id, payload。
    """
    target = await _require_identity(session, user_id)
    role = await role_crud.get(session, payload.role_id)
    if role is None:
        raise NotFound("角色不存在")
    new_role_codes = await role_crud.codes_of(session, role.id)
    await _assert_grant_allowed(
        session,
        operation,
        _GrantCheck(
            target=target,
            next_codes=new_role_codes | target.direct_codes,
            granted=new_role_codes,
            action="改派角色",
        ),
    )
    before = {"role_id": str(target.user.role_id)}
    target.user.role = role
    target.user.role_id = role.id
    await session.flush()
    audit.record(
        session,
        audit.Entry(
            actor=operation.operator.user,
            action=audit.ACTION_ROLE_ASSIGNED,
            target_type=TARGET_TYPE,
            target_id=str(user_id),
            change=audit.Change(
                before=before,
                after={"role_id": str(role.id), "role_name": role.name},
            ),
            source_ip=operation.source_ip,
        ),
    )
    return to_user_detail(await load_identity(session, target.user))


async def set_direct_permissions(
    session: AsyncSession,
    operation: Operation,
    *,
    user_id: uuid.UUID,
    payload: SetPermissionsIn,
) -> UserDetailOut:
    """覆盖式设置指定用户的直权并返回最新详情。

    Args: session, operation, user_id, payload。
    """
    target = await _require_identity(session, user_id)
    requested = frozenset(payload.codes)
    ids = await _resolve_codes(session, requested)
    await _assert_grant_allowed(
        session,
        operation,
        _GrantCheck(
            target=target,
            next_codes=target.role_codes | requested,
            granted=requested,
            action="设置直权",
        ),
    )
    before = {"direct_permissions": sorted(target.direct_codes)}
    await user_crud.replace_direct_permissions(
        session, user_id=user_id, permission_ids=frozenset(ids.values())
    )
    await session.flush()
    audit.record(
        session,
        audit.Entry(
            actor=operation.operator.user,
            action=audit.ACTION_DIRECT_PERMISSIONS_SET,
            target_type=TARGET_TYPE,
            target_id=str(user_id),
            change=audit.Change(
                before=before,
                after={"direct_permissions": sorted(requested)},
            ),
            source_ip=operation.source_ip,
        ),
    )
    return to_user_detail(await load_identity(session, target.user))


async def resolve_permission_ids(
    session: AsyncSession, codes: frozenset[str]
) -> dict[str, uuid.UUID]:
    """将权限码集合解析为权限 ID 映射。

    Args: session, codes。
    """
    return await _resolve_codes(session, codes)


async def _resolve_codes(
    session: AsyncSession, codes: frozenset[str]
) -> dict[str, uuid.UUID]:
    """校验并查询权限码对应的权限 ID 映射。

    Args: session, codes。
    """
    found = await permission_crud.ids_by_codes(session, codes)
    missing = codes - found.keys()
    if missing:
        raise ValidationFailed(
            "存在未登记的权限码",
            details=tuple(
                FieldError(
                    field="codes",
                    code="unknown_permission_code",
                    message=f"未登记的权限码：{code}",
                )
                for code in sorted(missing)
            ),
        )
    return found


@dataclass(frozen=True)
class _GrantCheck:
    """封装单次授权变更的校验输入。"""

    target: Identity
    next_codes: frozenset[str]
    granted: frozenset[str]
    action: str


async def _assert_grant_allowed(
    session: AsyncSession, operation: Operation, check: _GrantCheck
) -> None:
    """校验当前授权变更是否满足全部授权约束。

    Args: session, operation, check。
    """
    operator = operation.operator
    target = check.target
    guards.assert_target_not_higher(
        operator_codes=operator.codes,
        target_codes=target.codes,
        is_super=operator.is_super,
        action=check.action,
    )
    guards.assert_grantable(
        operator_codes=operator.codes,
        granted_codes=check.granted,
        is_super=operator.is_super,
    )
    guards.assert_keeps_admin_capability(
        operator_id=operator.user.id,
        target_id=target.user.id,
        remaining_codes=check.next_codes,
        required_codes=SELF_LOCK_GUARD_CODES & operator.codes,
    )
    await _assert_keeps_a_super_admin(
        session,
        target=target,
        next_codes=check.next_codes,
        action=check.action,
    )


async def _assert_keeps_a_super_admin(
    session: AsyncSession,
    *,
    target: Identity,
    next_codes: frozenset[str],
    action: str,
) -> None:
    """校验变更后系统仍保留至少一个启用中的全权账号。

    Args: session, target, next_codes, action。
    """
    if not target.is_active_super:
        return
    if guards.is_super_admin(next_codes, target.builtin_codes):
        return
    guards.assert_not_last_super_admin(
        is_target_super=True,
        super_admin_count=await count_super_admins(session),
        action=action,
    )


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
