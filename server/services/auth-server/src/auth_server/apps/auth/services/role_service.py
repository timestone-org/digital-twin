"""提供角色查询、创建、更新、权限设置与删除管理能力。"""

import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import role_crud, user_crud
from auth_server.apps.auth.crud.role import DEFAULT_ORDER, SORTABLE
from auth_server.apps.auth.errors import SelfLockout
from auth_server.apps.auth.models import Role, RolePermission
from auth_server.apps.auth.schemas import (
    RoleCreateIn,
    RoleOut,
    RolePermissionsIn,
    RoleUpdateIn,
)
from auth_server.apps.auth.services import audit, guards
from auth_server.apps.auth.services.grant_service import (
    SELF_LOCK_GUARD_CODES,
    resolve_permission_ids,
)
from auth_server.apps.auth.services.identity import (
    Operation,
    count_super_admins,
)
from auth_server.apps.auth.services.presenters import to_role_out
from lib.errors import Conflict, NotFound
from lib.web import Page, PageParams

TARGET_TYPE = "role"  # 审计目标类型


async def list_roles(
    session: AsyncSession,
    *,
    keyword: str | None,
    page: PageParams,
    sort: str | None,
) -> Page[RoleOut]:
    """分页查询角色列表及其权限与用户数量。

    Args: session, keyword, page, sort。
    """
    statement = role_crud.order_by_whitelist(
        role_crud.build_query(keyword=keyword),
        sort=sort,
        allowed=dict(SORTABLE),
        default=DEFAULT_ORDER,
    )
    rows, total = await role_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    ids = frozenset(row.id for row in rows)
    codes = await role_crud.codes_by_role(session, ids)
    counts = await role_crud.user_counts(session, ids)
    return Page[RoleOut](
        items=[
            to_role_out(
                row,
                codes=codes.get(row.id, frozenset()),
                user_count=counts.get(row.id, 0),
            )
            for row in rows
        ],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_role(session: AsyncSession, role_id: uuid.UUID) -> RoleOut:
    """查询指定角色的详情。

    Args: session, role_id。
    """
    role = await _require_role(session, role_id)
    return await _present(session, role)


async def create_role(
    session: AsyncSession,
    operation: Operation,
    *,
    payload: RoleCreateIn,
) -> RoleOut:
    """创建角色并可选授予初始权限码。

    Args: session, operation, payload。
    """
    requested = frozenset(payload.codes)
    ids = await resolve_permission_ids(session, requested)
    guards.assert_grantable(
        operator_codes=operation.operator.codes,
        granted_codes=requested,
        is_super=operation.operator.is_super,
    )
    role = Role(name=payload.name, description=payload.description)
    session.add(role)
    await _flush(session)
    if ids:
        for permission_id in sorted(ids.values()):
            session.add(
                RolePermission(role_id=role.id, permission_id=permission_id)
            )
        await session.flush()
    _audit(
        session,
        operation,
        audit.ACTION_ROLE_CREATED,
        role,
        audit.Change(
            after={"name": role.name, "permissions": sorted(requested)}
        ),
    )
    return to_role_out(role, codes=requested, user_count=0)


async def update_role(
    session: AsyncSession,
    operation: Operation,
    *,
    role_id: uuid.UUID,
    payload: RoleUpdateIn,
) -> RoleOut:
    """更新指定角色的基础信息。

    Args: session, operation, role_id, payload。
    """
    role = await _require_role(session, role_id)
    changes = payload.model_dump(exclude_unset=True)
    guards.assert_builtin_role_mutable(
        is_builtin=role.is_builtin,
        is_changing_name="name" in changes,
        is_changing_codes=False,
    )
    codes = await _assert_role_reachable(session, operation, role)
    before = {"name": role.name, "description": role.description}
    role_crud.apply_changes(role, changes)
    await _flush(session)
    _audit(
        session,
        operation,
        audit.ACTION_ROLE_UPDATED,
        role,
        audit.Change(
            before=before,
            after={"name": role.name, "description": role.description},
        ),
    )
    resolved_codes = (
        codes
        if codes is not None
        else await role_crud.codes_of(session, role.id)
    )
    return to_role_out(
        role,
        codes=resolved_codes,
        user_count=await user_crud.count_by_role(session, role.id),
    )


async def set_role_permissions(
    session: AsyncSession,
    operation: Operation,
    *,
    role_id: uuid.UUID,
    payload: RolePermissionsIn,
) -> RoleOut:
    """覆盖式设置指定角色的权限码集合。

    Args: session, operation, role_id, payload。
    """
    role = await _require_role(session, role_id)
    guards.assert_builtin_role_mutable(
        is_builtin=role.is_builtin,
        is_changing_name=False,
        is_changing_codes=True,
    )
    requested = frozenset(payload.codes)
    ids = await resolve_permission_ids(session, requested)
    current_codes = await role_crud.codes_of(session, role.id)
    guards.assert_role_not_higher(
        operator_codes=operation.operator.codes,
        role_codes=current_codes,
        is_super=operation.operator.is_super,
    )
    guards.assert_grantable(
        operator_codes=operation.operator.codes,
        granted_codes=requested,
        is_super=operation.operator.is_super,
    )
    _assert_keeps_own_admin_capability(operation, role, requested)
    user_count = await user_crud.count_by_role(session, role.id)
    should_check_supers = bool(current_codes - requested) and user_count > 0
    supers_before = (
        await count_super_admins(session) if should_check_supers else 0
    )
    before = {"permissions": sorted(current_codes)}
    await role_crud.replace_permissions(
        session, role_id=role.id, permission_ids=frozenset(ids.values())
    )
    await session.flush()
    if (
        should_check_supers
        and supers_before >= 1
        and await count_super_admins(session) == 0
    ):
        raise SelfLockout(
            "这会让系统失去最后一个全权账号，不能这样改该角色的权限"
        )
    _audit(
        session,
        operation,
        audit.ACTION_ROLE_PERMISSIONS_SET,
        role,
        audit.Change(before=before, after={"permissions": sorted(requested)}),
    )
    return to_role_out(role, codes=requested, user_count=user_count)


def _assert_keeps_own_admin_capability(
    operation: Operation, role: Role, requested: frozenset[str]
) -> None:
    """校验变更当前角色权限后操作者仍保留必需的管理权限码。

    Args: operation, role, requested。
    """
    operator = operation.operator
    if operator.user.role_id != role.id:
        return
    guards.assert_keeps_admin_capability(
        operator_id=operator.user.id,
        target_id=operator.user.id,
        remaining_codes=requested | operator.direct_codes,
        required_codes=SELF_LOCK_GUARD_CODES & operator.codes,
    )


async def delete_role(
    session: AsyncSession,
    operation: Operation,
    *,
    role_id: uuid.UUID,
) -> None:
    """删除未被用户占用的非内置角色。

    Args: session, operation, role_id。
    """
    role = await _require_role(session, role_id)
    guards.assert_builtin_role_mutable(
        is_builtin=role.is_builtin,
        is_changing_name=True,
        is_changing_codes=True,
    )
    await _assert_role_reachable(session, operation, role)
    if await user_crud.count_by_role(session, role.id) > 0:
        raise Conflict("该角色下还有用户，请先改派后再删除")
    _audit(
        session,
        operation,
        audit.ACTION_ROLE_DELETED,
        role,
        audit.Change(before={"name": role.name}),
    )
    await role_crud.delete(session, role)
    try:
        await session.flush()
    except IntegrityError as error:
        raise Conflict("该角色下还有用户，请先改派后再删除") from error


async def _assert_role_reachable(
    session: AsyncSession, operation: Operation, role: Role
) -> frozenset[str] | None:
    """校验操作者有权修改目标角色，非全权操作者时返回目标角色当前权限码。

    Args: session, operation, role。
    """
    if operation.operator.is_super:
        return None
    codes = await role_crud.codes_of(session, role.id)
    guards.assert_role_not_higher(
        operator_codes=operation.operator.codes,
        role_codes=codes,
        is_super=False,
    )
    return codes


async def _require_role(session: AsyncSession, role_id: uuid.UUID) -> Role:
    """按 ID 获取角色，不存在时报错。

    Args: session, role_id。
    """
    role = await role_crud.get(session, role_id)
    if role is None:
        raise NotFound("角色不存在")
    return role


async def _present(session: AsyncSession, role: Role) -> RoleOut:
    """将角色实体装配为对外详情模型。

    Args: session, role。
    """
    return to_role_out(
        role,
        codes=await role_crud.codes_of(session, role.id),
        user_count=await user_crud.count_by_role(session, role.id),
    )


def _audit(
    session: AsyncSession,
    operation: Operation,
    action: str,
    role: Role,
    change: audit.Change = audit.NO_CHANGE,
) -> None:
    """记录角色管理操作的审计日志。

    Args: session, operation, action, role, change。
    """
    audit.record(
        session,
        audit.Entry(
            actor=operation.operator.user,
            action=action,
            target_type=TARGET_TYPE,
            target_id=str(role.id),
            change=change,
            source_ip=operation.source_ip,
        ),
    )


async def _flush(session: AsyncSession) -> None:
    """刷新会话并将角色名冲突转换为业务冲突错误。

    Args: session。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        raise Conflict("角色名已被占用") from error
