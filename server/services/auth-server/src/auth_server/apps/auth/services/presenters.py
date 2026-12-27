"""提供认证领域实体到对外响应模型的转换能力。"""

import uuid
from datetime import datetime
from typing import TypedDict, cast

from auth_server.apps.auth.models import (
    ApiKey,
    Permission,
    Role,
    RouteRule,
    User,
)
from auth_server.apps.auth.schemas import (
    ApiKeyOut,
    HttpMethod,
    MatchMode,
    PermissionOut,
    RoleOut,
    RoleRef,
    RouteRuleOut,
    UserDetailOut,
    UserListItemOut,
)
from auth_server.apps.auth.services.identity import Identity


class _UserFields(TypedDict):
    """封装用户实体的基础对外展示字段。"""

    id: uuid.UUID
    username: str
    email: str
    full_name: str | None
    avatar_url: str | None
    phone: str | None
    is_active: bool
    last_login_at: datetime | None
    created_at: datetime
    updated_at: datetime
    role: RoleRef


def to_role_ref(role: Role) -> RoleRef:
    """将角色实体转换为引用模型。

    Args: role。
    """
    return RoleRef(
        id=role.id,
        name=role.name,
        description=role.description,
        is_builtin=role.is_builtin,
    )


def _user_fields(user: User) -> _UserFields:
    """提取用户实体的对外基础展示字段字典。

    Args: user。
    """
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "avatar_url": user.avatar_url,
        "phone": user.phone,
        "is_active": user.is_active,
        "last_login_at": user.last_login_at,
        "created_at": user.created_at,
        "updated_at": user.updated_at,
        "role": to_role_ref(user.role),
    }


def to_user_list_item(user: User, *, direct_count: int) -> UserListItemOut:
    """将用户实体转换为列表项模型。

    Args: user, direct_count。
    """
    return UserListItemOut(
        **_user_fields(user),
        direct_permission_count=direct_count,
    )


def to_user_detail(identity: Identity) -> UserDetailOut:
    """将身份视图转换为用户详情模型。

    Args: identity。
    """
    return UserDetailOut(
        **_user_fields(identity.user),
        role_permissions=sorted(identity.role_codes),
        direct_permissions=sorted(identity.direct_codes),
        permissions=sorted(identity.codes),
    )


def to_role_out(
    role: Role, *, codes: frozenset[str], user_count: int
) -> RoleOut:
    """将角色实体及其统计信息转换为角色详情模型。

    Args: role, codes, user_count。
    """
    return RoleOut(
        id=role.id,
        name=role.name,
        description=role.description,
        is_builtin=role.is_builtin,
        created_at=role.created_at,
        updated_at=role.updated_at,
        permissions=sorted(codes),
        user_count=user_count,
    )


def to_permission_out(permission: Permission) -> PermissionOut:
    """将权限实体转换为对外权限模型。

    Args: permission。
    """
    return PermissionOut.model_validate(permission)


def to_api_key_out(key: ApiKey, *, now: datetime) -> ApiKeyOut:
    """将 API 密钥实体转换为不含明文的元信息模型。

    Args: key, now。
    """
    return ApiKeyOut(
        id=key.id,
        user_id=key.user_id,
        name=key.name,
        prefix=key.prefix,
        is_active=key.is_usable(now),
        expires_at=key.expires_at,
        last_used_at=key.last_used_at,
        revoked_at=key.revoked_at,
        created_at=key.created_at,
    )


def to_route_rule_out(rule: RouteRule) -> RouteRuleOut:
    """将路由规则实体转换为对外规则模型。

    Args: rule。
    """
    return RouteRuleOut(
        id=rule.id,
        http_method=cast(HttpMethod, rule.http_method),
        match_mode=cast(MatchMode, rule.match_mode),
        path_pattern=rule.path_pattern,
        permission_codes=sorted(rule.permission_codes),
        priority=rule.priority,
        is_enabled=rule.is_enabled,
        is_builtin=rule.is_builtin,
        description=rule.description,
        created_at=rule.created_at,
        updated_at=rule.updated_at,
    )
