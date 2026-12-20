"""定义审计动作标识、变更模型与审计记录写入能力。"""

from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.models import AuditLog, User
from lib.logging import current_log_context

ACTION_USER_CREATED = "user_created"  # 创建用户事件
ACTION_USER_UPDATED = "user_updated"  # 更新用户事件
ACTION_USER_DELETED = "user_deleted"  # 删除用户事件
ACTION_USER_ACTIVATED = "user_activated"  # 启用用户事件
ACTION_USER_DEACTIVATED = "user_deactivated"  # 停用用户事件
ACTION_PASSWORD_RESET = "user_password_reset"  # noqa: S105  重置口令事件
ACTION_ROLE_ASSIGNED = "user_role_assigned"  # 指派角色事件
# 设置直接权限事件
ACTION_DIRECT_PERMISSIONS_SET = "user_direct_permissions_set"
ACTION_ROLE_CREATED = "role_created"  # 创建角色事件
ACTION_ROLE_UPDATED = "role_updated"  # 更新角色事件
ACTION_ROLE_DELETED = "role_deleted"  # 删除角色事件
ACTION_ROLE_PERMISSIONS_SET = "role_permissions_set"  # 设置角色权限事件
ACTION_API_KEY_ISSUED = "api_key_issued"  # 签发密钥事件
ACTION_API_KEY_REVOKED = "api_key_revoked"  # 吊销密钥事件
ACTION_ROUTE_RULE_CREATED = "route_rule_created"  # 创建路由规则事件
ACTION_ROUTE_RULE_UPDATED = "route_rule_updated"  # 更新路由规则事件
ACTION_ROUTE_RULE_DELETED = "route_rule_deleted"  # 删除路由规则事件


@dataclass(frozen=True)
class Change:
    """表示单次变更前后的值快照。"""

    before: dict[str, Any] | None = None
    after: dict[str, Any] | None = None


NO_CHANGE = Change()  # 空变更对象


@dataclass(frozen=True)
class Entry:
    """表示待写入的审计记录内容。"""

    actor: User
    action: str
    target_type: str
    target_id: str | None = None
    change: Change = NO_CHANGE
    source_ip: str | None = None


def record(session: AsyncSession, entry: Entry) -> AuditLog:
    """将审计记录写入当前数据库会话。

    Args: session, entry。
    """
    row = AuditLog(
        actor_id=entry.actor.id,
        actor_username=entry.actor.username,
        action=entry.action,
        target_type=entry.target_type,
        target_id=entry.target_id,
        before=entry.change.before,
        after=entry.change.after,
        source_ip=entry.source_ip,
        trace_id=current_log_context().trace_id,
    )
    session.add(row)
    return row
