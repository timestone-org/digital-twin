"""HTTP 路由。业务不写在这里，路由函数只做取参 → 调 service → 包封。"""

from fastapi import APIRouter

from opcua_server.apps.instance.api import (
    instances,
    internal,
    nodes,
    publish_params,
    security,
)

ROUTERS: tuple[APIRouter, ...] = (
    instances.router,
    internal.router,
    nodes.router,
    publish_params.router,
    security.router,
)

__all__ = ["ROUTERS"]
