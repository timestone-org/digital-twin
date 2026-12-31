"""汇总并导出认证与授权 HTTP 路由。"""

from fastapi import APIRouter

from auth_server.apps.auth.api import (
    api_keys,
    internal,
    permissions,
    roles,
    route_rules,
    sessions,
    users,
)

ROUTERS: tuple[APIRouter, ...] = (  # 对外与内部路由集合
    sessions.router,
    users.router,
    api_keys.router,
    roles.router,
    permissions.router,
    route_rules.router,
    internal.router,
)

__all__ = ["ROUTERS"]
