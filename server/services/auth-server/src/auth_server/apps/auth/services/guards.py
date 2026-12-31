"""提供授权变更所需的纯函数安全不变式校验能力。"""

import uuid

from auth_server.apps.auth.errors import (
    BuiltinImmutable,
    GrantExceedsOperator,
    SelfLockout,
    TargetHigherPrivileged,
)


def is_super_admin(
    held_codes: frozenset[str], builtin_codes: frozenset[str]
) -> bool:
    """判断给定权限码集合是否覆盖全部内置权限码。

    Args: held_codes, builtin_codes。
    """
    return bool(builtin_codes) and builtin_codes <= held_codes


def assert_grantable(
    *,
    operator_codes: frozenset[str],
    granted_codes: frozenset[str],
    is_super: bool,
) -> None:
    """校验待授予权限码未超出操作者自身权限范围。

    Args: operator_codes, granted_codes, is_super。
    """
    if is_super:
        return
    exceeding = granted_codes - operator_codes
    if exceeding:
        listed = "、".join(sorted(exceeding))
        raise GrantExceedsOperator(f"不能授予自己不具备的权限：{listed}")


def assert_target_not_higher(
    *,
    operator_codes: frozenset[str],
    target_codes: frozenset[str],
    is_super: bool,
    action: str,
) -> None:
    """校验目标账号权限不高于操作者。

    Args: operator_codes, target_codes, is_super, action。
    """
    if is_super:
        return
    if target_codes - operator_codes:
        raise TargetHigherPrivileged(f"目标账号的权限高于你，无法{action}")


def assert_role_not_higher(
    *,
    operator_codes: frozenset[str],
    role_codes: frozenset[str],
    is_super: bool,
) -> None:
    """校验待修改角色当前权限不高于操作者。

    Args: operator_codes, role_codes, is_super。
    """
    if is_super:
        return
    if role_codes - operator_codes:
        raise TargetHigherPrivileged("该角色的权限高于你，无法修改")


def assert_builtin_role_mutable(
    *,
    is_builtin: bool,
    is_changing_name: bool,
    is_changing_codes: bool,
) -> None:
    """校验内置角色未被修改名称或权限集。

    Args: is_builtin, is_changing_name, is_changing_codes。
    """
    if not is_builtin:
        return
    if is_changing_name:
        raise BuiltinImmutable("内置角色的名称不可修改")
    if is_changing_codes:
        raise BuiltinImmutable("内置角色的权限集由种子维护，不可修改")


def assert_not_self(
    *, operator_id: uuid.UUID, target_id: uuid.UUID, action: str
) -> None:
    """校验操作目标不是操作者本人。

    Args: operator_id, target_id, action。
    """
    if operator_id == target_id:
        raise SelfLockout(f"不能对自己{action}")


def assert_not_last_super_admin(
    *, is_target_super: bool, super_admin_count: int, action: str
) -> None:
    """校验操作不会移除系统最后一个全权账号。

    Args: is_target_super, super_admin_count, action。
    """
    if is_target_super and super_admin_count <= 1:
        raise SelfLockout(f"这是最后一个全权账号，不能{action}")


def assert_keeps_admin_capability(
    *,
    operator_id: uuid.UUID,
    target_id: uuid.UUID,
    remaining_codes: frozenset[str],
    required_codes: frozenset[str],
) -> None:
    """校验修改自身权限时保留必需的管理权限码。

    Args: operator_id, target_id, remaining_codes, required_codes。
    """
    if operator_id != target_id:
        return
    missing = required_codes - remaining_codes
    if missing:
        listed = "、".join(sorted(missing))
        raise SelfLockout(f"该操作会移除你自己的管理权限：{listed}")
