"""验证授权越权与防自锁守卫的五条不变式。"""

import uuid

import pytest

from auth_server.apps.auth.errors import (
    BuiltinImmutable,
    GrantExceedsOperator,
    SelfLockout,
    TargetHigherPrivileged,
)
from auth_server.apps.auth.services import guards

BUILTIN = frozenset({"a", "b", "c"})  # 测试内置权限码集合
OPERATOR = uuid.UUID("00000000-0000-4000-8000-000000000001")  # 操作者标识
TARGET = uuid.UUID("00000000-0000-4000-8000-000000000002")  # 目标用户标识


def test_holder_of_every_builtin_code_is_super_admin() -> None:
    """验证持有全部内置权限码即判定为超级管理员。"""
    assert guards.is_super_admin(BUILTIN, BUILTIN)
    assert guards.is_super_admin(BUILTIN | {"custom"}, BUILTIN)


def test_missing_one_builtin_code_is_not_super_admin() -> None:
    """验证缺少任一内置权限码即不判定为超级管理员。"""
    assert not guards.is_super_admin(frozenset({"a", "b"}), BUILTIN)


def test_empty_builtin_baseline_never_yields_super_admin() -> None:
    """验证内置权限基线为空时不会判定为超级管理员。"""
    assert not guards.is_super_admin(frozenset({"a"}), frozenset())


def test_cannot_grant_codes_the_operator_lacks() -> None:
    """验证非超管不得授予自身未持有的权限码。"""
    with pytest.raises(GrantExceedsOperator) as caught:
        guards.assert_grantable(
            operator_codes=frozenset({"a"}),
            granted_codes=frozenset({"a", "b"}),
            is_super=False,
        )
    assert "b" in str(caught.value)


def test_super_admin_may_grant_anything() -> None:
    """验证超级管理员可授予任意权限码。"""
    guards.assert_grantable(
        operator_codes=frozenset(),
        granted_codes=frozenset({"z"}),
        is_super=True,
    )


def test_cannot_touch_a_more_privileged_target() -> None:
    """验证非超管不得操作权限高于自身的目标账号。"""
    with pytest.raises(TargetHigherPrivileged):
        guards.assert_target_not_higher(
            operator_codes=frozenset({"a"}),
            target_codes=frozenset({"a", "b"}),
            is_super=False,
            action="重置密码",
        )


def test_may_touch_an_equally_or_less_privileged_target() -> None:
    """验证可操作权限不高于自身的目标账号。"""
    guards.assert_target_not_higher(
        operator_codes=frozenset({"a", "b"}),
        target_codes=frozenset({"a"}),
        is_super=False,
        action="修改",
    )


def test_cannot_edit_a_role_whose_current_codes_exceed_the_operator() -> None:
    """验证非超管不得编辑包含自身未持有权限的角色。"""
    with pytest.raises(TargetHigherPrivileged):
        guards.assert_role_not_higher(
            operator_codes=frozenset({"a"}),
            role_codes=frozenset({"a", "b"}),
            is_super=False,
        )


def test_builtin_role_name_and_codes_are_immutable() -> None:
    """验证内置角色的名称与权限集合不可修改。"""
    with pytest.raises(BuiltinImmutable):
        guards.assert_builtin_role_mutable(
            is_builtin=True, is_changing_name=True, is_changing_codes=False
        )
    with pytest.raises(BuiltinImmutable):
        guards.assert_builtin_role_mutable(
            is_builtin=True, is_changing_name=False, is_changing_codes=True
        )


def test_builtin_role_description_stays_editable() -> None:
    """验证内置角色允许仅修改描述。"""
    guards.assert_builtin_role_mutable(
        is_builtin=True, is_changing_name=False, is_changing_codes=False
    )


def test_custom_role_is_fully_mutable() -> None:
    """验证自定义角色允许修改名称与权限集合。"""
    guards.assert_builtin_role_mutable(
        is_builtin=False, is_changing_name=True, is_changing_codes=True
    )


def test_cannot_act_on_self() -> None:
    """验证禁止对当前操作者自身执行受限操作。"""
    with pytest.raises(SelfLockout):
        guards.assert_not_self(
            operator_id=OPERATOR, target_id=OPERATOR, action="执行删除"
        )


def test_last_super_admin_is_protected() -> None:
    """验证最后一个超级管理员受到防自锁保护。"""
    with pytest.raises(SelfLockout):
        guards.assert_not_last_super_admin(
            is_target_super=True, super_admin_count=1, action="删除"
        )


def test_non_super_target_is_not_protected_by_the_last_admin_rule() -> None:
    """验证非超管目标不受最后超管保护规则限制。"""
    guards.assert_not_last_super_admin(
        is_target_super=False, super_admin_count=1, action="删除"
    )


def test_dropping_own_management_codes_is_refused() -> None:
    """验证操作者不得移除自身的管理权限码。"""
    with pytest.raises(SelfLockout):
        guards.assert_keeps_admin_capability(
            operator_id=OPERATOR,
            target_id=OPERATOR,
            remaining_codes=frozenset(),
            required_codes=frozenset({"user:grant"}),
        )


def test_dropping_someone_elses_codes_is_allowed() -> None:
    """验证操作者可移除其他账号的管理权限码。"""
    guards.assert_keeps_admin_capability(
        operator_id=OPERATOR,
        target_id=TARGET,
        remaining_codes=frozenset(),
        required_codes=frozenset({"user:grant"}),
    )
